import { readWampFrame } from "../shared/wamp-frame.js";
import {
  FrameHistory,
  beginOverrideSave,
  withSavedOverride,
} from "./capture-history.js";
import {
  commitOverridePage,
  retireOverride,
  runOverrideEdit,
  syncPersistentOverride,
  watchOverrideRoutes,
} from "./persistent-override.js";
import { StoredReloadOverrides } from "./reload-override-storage.js";
import {
  OverrideReadiness,
  isValidOverrideBody,
  readOverrideDocument,
  refreshOverrideDocument,
  ReloadOverrides,
} from "./reload-overrides.js";

/** @typedef {import("../shared/capture-contracts.js").CapturedFrame} CapturedFrame */
/** @typedef {import("../shared/capture-contracts.js").CapturePortRequest} CapturePortRequest */
/** @typedef {import("../shared/capture-contracts.js").CaptureResponses} CaptureResponses */
/** @typedef {import("../shared/capture-contracts.js").CaptureUpdate} CaptureUpdate */
/** @typedef {import("../shared/capture-contracts.js").SocketSummary} SocketSummary */
/** @typedef {import("../shared/capture-contracts.js").WorkerMessage} WorkerMessage */
/** @typedef {NonNullable<ReturnType<typeof readOverrideDocument>>} OverrideDocument */
/** @typedef {Extract<WorkerMessage, {type: "arm-response-override"}>} ArmResponseOverrideRequest */
/** @typedef {Extract<WorkerMessage, {type: "get-saved-response-override"}>} GetSavedResponseOverrideRequest */
/** @typedef {Omit<import("../shared/capture-contracts.js").SocketDetail, "messageCount" | "messages"> & {history: FrameHistory, savedOverrides: Map<string, string | null>, reloadDocument: ReturnType<typeof readOverrideDocument>}} SocketRecord */
/** @typedef {{connections: boolean, allMessages: boolean, socketKeys: Set<string>}} PendingCaptureUpdate */

/** @type {Map<number, Map<string, SocketRecord>>} */
const socketsByTab = new Map();
const reloadOverrides = chrome.storage?.session
  ? new StoredReloadOverrides(chrome.storage.session)
  : new ReloadOverrides();
watchOverrideRoutes(reloadOverrides);
const overrideReadiness = new OverrideReadiness();
const extensionId = chrome.runtime.id;
const MAX_OVERRIDE_BODY_CHARACTERS = 1_048_576;
const CAPTURE_UPDATE_DELAY = 32;
/** @type {Map<number, Set<chrome.runtime.Port>>} */
const subscribersByTab = new Map();
/** @type {Map<number, PendingCaptureUpdate>} */
const pendingCaptureUpdates = new Map();
/** @type {ReturnType<typeof setTimeout> | null} */
let captureUpdateTimer = null;

/** @param {number} tabId @param {chrome.runtime.Port} port */
function removeSubscriber(tabId, port) {
  const subscribers = subscribersByTab.get(tabId);
  if (!subscribers) return;
  subscribers.delete(port);
  if (subscribers.size === 0) {
    subscribersByTab.delete(tabId);
    pendingCaptureUpdates.delete(tabId);
  }
}

/** @param {number} tabId @param {chrome.runtime.Port} port @param {CaptureUpdate} update */
function postCaptureUpdate(tabId, port, update) {
  try {
    port.postMessage(update);
  } catch {
    // The panel can close after the batch was queued.
    removeSubscriber(tabId, port);
  }
}

function flushCaptureUpdates() {
  captureUpdateTimer = null;
  const pending = Array.from(pendingCaptureUpdates);
  pendingCaptureUpdates.clear();
  for (const [tabId, change] of pending) {
    /** @type {CaptureUpdate} */
    const update = {
      ...change,
      type: "capture-updated",
      socketKeys: Array.from(change.socketKeys),
    };
    for (const port of subscribersByTab.get(tabId) ?? [])
      postCaptureUpdate(tabId, port, update);
  }
}

/** @param {number} tabId @param {{connections?: boolean, allMessages?: boolean, socketKey?: string}} [change] */
function queueCaptureUpdate(
  tabId,
  { connections = false, allMessages = false, socketKey } = {},
) {
  if (!subscribersByTab.has(tabId)) return;
  const queued = pendingCaptureUpdates.get(tabId);
  const socketKeys = queued?.socketKeys ?? new Set();
  pendingCaptureUpdates.set(tabId, {
    connections: connections || queued?.connections === true,
    allMessages: allMessages || queued?.allMessages === true,
    socketKeys:
      socketKey && !socketKeys.has(socketKey)
        ? new Set([...socketKeys, socketKey])
        : socketKeys,
  });
  if (captureUpdateTimer === null)
    captureUpdateTimer = setTimeout(flushCaptureUpdates, CAPTURE_UPDATE_DELAY);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "wamp-capture") return;
  /** @type {number | null} */
  let tabId = null;
  port.onMessage.addListener(
    /** @param {CapturePortRequest | undefined} message */ (message) => {
      if (
        tabId !== null ||
        message?.type !== "subscribe" ||
        !Number.isInteger(message.tabId) ||
        message.tabId < 0
      )
        return;
      tabId = message.tabId;
      const subscribers = subscribersByTab.get(tabId) ?? new Set();
      subscribers.add(port);
      subscribersByTab.set(tabId, subscribers);
      postCaptureUpdate(tabId, port, { type: "capture-ready" });
    },
  );
  port.onDisconnect.addListener(() => {
    if (tabId !== null) removeSubscriber(tabId, port);
  });
});

/** @param {number} tabId */
function getTabStore(tabId) {
  let store = socketsByTab.get(tabId);
  if (!store) {
    store = new Map();
    socketsByTab.set(tabId, store);
  }
  return store;
}

/** @param {number} frameId @param {number} socketId @param {string | null} [documentId] */
function makeSocketKey(frameId, socketId, documentId) {
  const key = `${frameId}:${socketId}`;
  return documentId ? `${key}:${documentId}` : key;
}

/** @param {SocketRecord} socketInfo */
function hasWampSubprotocol(socketInfo) {
  const protocolValues = [socketInfo.protocol, socketInfo.requestedProtocols]
    .filter(Boolean)
    .flatMap((value) => String(value).split(","))
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  return protocolValues.some(
    (value) => value === "wamp" || value.startsWith("wamp."),
  );
}

/** @param {number} tabId @param {number} frameId @param {number} socketId @param {string | null} documentId */
function getSocketRecord(tabId, frameId, socketId, documentId) {
  const socketStore = getTabStore(tabId);
  const socketKey = makeSocketKey(frameId, socketId, documentId);
  const previous = socketStore.get(socketKey);

  if (previous) {
    return { socketStore, socketKey, record: previous };
  }

  /** @type {SocketRecord} */
  const record = {
    id: socketId,
    frameId,
    documentId,
    tabId,
    url: "",
    state: "UNKNOWN",
    createdAt: "",
    protocol: "",
    requestedProtocols: "",
    extensions: "",
    eventType: "created",
    updatedAt: "",
    history: new FrameHistory(),
    savedOverrides: new Map(),
    reloadDocument: null,
    lastMessageAt: "",
    overrideSourceMessageId: null,
  };

  socketStore.set(socketKey, record);
  return { socketStore, socketKey, record };
}

/** @param {SocketRecord} socketInfo @returns {SocketSummary} */
function toSocketSummary(socketInfo) {
  return {
    id: socketInfo.id,
    frameId: socketInfo.frameId,
    documentId: socketInfo.documentId,
    tabId: socketInfo.tabId,
    url: socketInfo.url,
    state: socketInfo.state,
    createdAt: socketInfo.createdAt,
    protocol: socketInfo.protocol,
    requestedProtocols: socketInfo.requestedProtocols,
    extensions: socketInfo.extensions,
    eventType: socketInfo.eventType,
    updatedAt: socketInfo.updatedAt,
    messageCount: socketInfo.history.size,
    lastMessageAt: socketInfo.lastMessageAt || "",
    overrideSourceMessageId: socketInfo.overrideSourceMessageId ?? null,
  };
}

/** @param {number} tabId @param {string} socketKey @param {number | null | undefined} source */
function updateOverrideSource(tabId, socketKey, source) {
  const socketStore = socketsByTab.get(tabId);
  const socket = socketStore?.get(socketKey);
  if (
    !socketStore ||
    socket?.state !== "OPEN" ||
    socket.documentEnded ||
    socket.protocol !== "wamp.2.json" ||
    (source !== null &&
      (typeof source !== "number" ||
        !Number.isSafeInteger(source) ||
        source < 1))
  ) {
    return false;
  }
  if (socket.overrideSourceMessageId !== source) {
    socketStore.set(socketKey, { ...socket, overrideSourceMessageId: source });
    queueCaptureUpdate(tabId, { connections: true, socketKey });
  }
  return true;
}

/** @param {OverrideDocument} scope @param {string} token @param {boolean} [ready] @param {number} [revision] */
async function markOverrideReady(scope, token, ready = true, revision) {
  const pending = await reloadOverrides.inspect(scope.tabId, token);
  const accepted = overrideReadiness.record(
    pending,
    scope,
    token,
    ready,
    revision,
  );
  if (accepted) queueCaptureUpdate(scope.tabId, { connections: true });
  return accepted;
}

/** @param {number} tabId @param {string} token @param {{enabled: boolean} | {resultBody: string}} change */
function updatePersistentOverride(tabId, token, change) {
  return runOverrideEdit(tabId, async () => {
    const pending = await ("enabled" in change
      ? reloadOverrides.setEnabled(tabId, token, change.enabled)
      : reloadOverrides.setResultBody(tabId, token, change.resultBody));
    if (!pending?.rule.persistent) return { ok: false };
    if (await syncPersistentOverride(pending))
      await markOverrideReady(
        pending.owner,
        token,
        pending.rule.persistent.enabled,
        pending.rule.persistent.revision,
      );
    queueCaptureUpdate(tabId, { connections: true });
    return { ok: true };
  });
}

/** @param {number} tabId @param {string} token */
function deleteOverride(tabId, token) {
  return runOverrideEdit(tabId, async () => {
    const removed = await reloadOverrides.remove(tabId, token);
    if (!removed) return { ok: false };

    await retireOverride(removed);
    overrideReadiness.clear(tabId, token);
    queueCaptureUpdate(tabId, { connections: true });
    return { ok: true };
  });
}

/** @param {number} tabId */
async function getResponseOverrideStatus(tabId) {
  const sockets = Array.from(socketsByTab.get(tabId)?.values() ?? []);
  return {
    overrides: (await reloadOverrides.list(tabId)).flatMap((entry) => {
      const status = overrideReadiness.describe(tabId, entry, sockets);
      return status ? [status] : [];
    }),
  };
}

/** @param {CapturedFrame[]} frames @param {number} callMessageId @param {number} resultMessageId */
function readCapturedOverrideCall(frames, callMessageId, resultMessageId) {
  const call = frames.find((frame) => frame.messageId === callMessageId);
  const result = frames.find((frame) => frame.messageId === resultMessageId);
  if (
    call?.direction !== "sent" ||
    result?.direction !== "received" ||
    (result.overridden && !isValidOverrideBody(result.originalResultBody))
  )
    return null;

  const request = readWampFrame(call).payload.value;
  const response = readWampFrame(result).payload.value;
  if (!Array.isArray(request) || !Array.isArray(response)) return null;
  const procedure = request[3];
  const details = response[2];
  if (
    request[0] !== 48 ||
    typeof procedure !== "string" ||
    !procedure ||
    response[0] !== 50 ||
    request[1] !== response[1] ||
    !details ||
    typeof details !== "object" ||
    Array.isArray(details) ||
    details.progress === true
  )
    return null;

  const keywords = request[5];
  const topic =
    keywords && typeof keywords === "object" && !Array.isArray(keywords)
      ? keywords.topic
      : null;
  return {
    procedure,
    topic: typeof topic === "string" && topic.trim() ? topic : null,
  };
}

/** @param {ArmResponseOverrideRequest | GetSavedResponseOverrideRequest} request @param {chrome.runtime.MessageSender} sender */
function findOverrideSource(request, sender) {
  const {
    tabId,
    frameId,
    documentId,
    socketId,
    callMessageId,
    resultMessageId,
  } = request;
  if (
    !isOverridePanel(sender, tabId) ||
    ![frameId, socketId, callMessageId, resultMessageId].every(
      Number.isSafeInteger,
    ) ||
    frameId < 0 ||
    socketId < 1 ||
    callMessageId < 1 ||
    resultMessageId <= callMessageId ||
    typeof documentId !== "string" ||
    !documentId
  )
    return null;

  const socketKey = makeSocketKey(frameId, socketId, documentId);
  const socket = socketsByTab.get(tabId)?.get(socketKey);
  if (!socket || socket.documentEnded || socket.protocol !== "wamp.2.json")
    return null;

  return {
    socket,
    socketKey,
    sourceKey: `${callMessageId}:${resultMessageId}`,
  };
}

/** @param {chrome.runtime.MessageSender} sender @param {number} tabId */
function isOverridePanel(sender, tabId) {
  if (sender.id !== extensionId || !Number.isSafeInteger(tabId) || tabId < 0)
    return false;

  const panelUrl = chrome.runtime.getURL("src/devtools/panel.html");
  const senderUrl = sender.url;
  if (senderUrl === panelUrl) return true;

  return (
    sender.frameId === 0 &&
    typeof sender.tab?.id === "number" &&
    senderUrl?.startsWith(`${panelUrl}?`) === true &&
    new URL(senderUrl).searchParams.get("tabId") === String(tabId)
  );
}

/** @param {GetSavedResponseOverrideRequest} request @param {chrome.runtime.MessageSender} sender @returns {Promise<CaptureResponses["get-saved-response-override"]>} */
async function getSavedResponseOverride(request, sender) {
  const target = findOverrideSource(request, sender);
  if (!target) return { saved: null };
  const { socket, sourceKey } = target;
  const call = readCapturedOverrideCall(
    socket.history.toArray(),
    request.callMessageId,
    request.resultMessageId,
  );
  if (!call) return { saved: null };

  const resultBody = socket.savedOverrides.get(sourceKey);
  const saved = resultBody === undefined ? null : { resultBody };
  if (!socket.reloadDocument) return { saved };
  const existing = (await reloadOverrides.list(request.tabId)).find(
    ({ rule, owner }) =>
      rule.persistent &&
      owner.documentId === request.documentId &&
      owner.frameId === request.frameId &&
      rule.procedure === call.procedure &&
      rule.topic === call.topic,
  );
  return {
    saved,
    ...(existing
      ? {
          rule: {
            token: existing.rule.token,
            resultBody: existing.rule.resultBody,
          },
        }
      : {}),
  };
}

/** @param {ArmResponseOverrideRequest} request @param {chrome.runtime.MessageSender} sender */
async function armResponseOverride(request, sender) {
  const { tabId, callMessageId, resultMessageId, resultBody, persistent } =
    request;
  const target = findOverrideSource(request, sender);
  if (
    !target ||
    target.socket.state !== "OPEN" ||
    (persistent !== undefined &&
      (persistent !== true || !target.socket.reloadDocument)) ||
    (resultBody !== undefined &&
      (typeof resultBody !== "string" ||
        resultBody.length > MAX_OVERRIDE_BODY_CHARACTERS)) ||
    !readCapturedOverrideCall(
      target.socket.history.toArray(),
      callMessageId,
      resultMessageId,
    )
  )
    return { ok: false };
  const apply = () => applyResponseOverride(request, target);
  return target.socket.reloadDocument ? runOverrideEdit(tabId, apply) : apply();
}

/** @param {ArmResponseOverrideRequest} request @param {NonNullable<ReturnType<typeof findOverrideSource>>} target */
async function applyResponseOverride(request, target) {
  const {
    type,
    tabId,
    documentId,
    socketId,
    callMessageId,
    resultMessageId,
    resultBody,
    persistent,
  } = request;
  const { socket, socketKey, sourceKey } = target;
  const scope = socket.reloadDocument
    ? await refreshOverrideDocument(socket.reloadDocument)
    : null;
  if (
    (persistent && !scope) ||
    socketsByTab.get(tabId)?.get(socketKey)?.history !== socket.history
  )
    return { ok: false };
  const reload = scope ? await reloadOverrides.begin(scope) : null;
  const finishSave = beginOverrideSave(socket.history, sourceKey);
  let ok = false;
  /** @type {import("../shared/capture-contracts.js").ReloadOverrideRule | undefined} */
  let rule;
  try {
    const response = await chrome.tabs.sendMessage(
      tabId,
      {
        type,
        socketId,
        callMessageId,
        resultMessageId,
        ...(resultBody === undefined ? {} : { resultBody }),
        ...(reload ? { reloadToken: reload.token } : {}),
        ...(persistent ? { persistent } : {}),
      },
      { documentId },
    );
    rule = response?.reload;
    ok =
      response?.ok === true &&
      (!persistent || rule?.persistent?.enabled === true);
  } finally {
    if (!ok) await reload?.finish(false);
    if (!ok) finishSave(false);
  }
  if (!ok) return { ok };

  let replaced;
  try {
    replaced = await reload?.finish(ok, rule);
  } catch (error) {
    finishSave(false);
    if (scope && rule && !rule.persistent) {
      await retireOverride({ owner: scope, rule, navigation: 0 });
      for (const { rule: saved } of await reloadOverrides.list(tabId))
        if (!saved.persistent) overrideReadiness.clear(tabId, saved.token);
      queueCaptureUpdate(tabId, { connections: true });
    }
    throw error;
  }
  if (finishSave(ok) && !persistent) {
    const socketStore = socketsByTab.get(tabId);
    const latest = socketStore?.get(socketKey);
    if (
      socketStore &&
      latest?.history === socket.history &&
      !latest.documentEnded
    )
      socketStore.set(
        socketKey,
        withSavedOverride(latest, sourceKey, resultBody ?? null),
      );
  }
  if (!reload) return { ok };
  for (const entry of replaced ?? []) {
    overrideReadiness.clear(tabId, entry.rule.token);
    await retireOverride(entry);
  }
  if (rule?.persistent) {
    const pending = await reloadOverrides.inspect(tabId, rule.token);
    if (!pending) return { ok: false };
    if (await syncPersistentOverride(pending))
      await markOverrideReady(
        pending.owner,
        rule.token,
        true,
        rule.persistent.revision,
      );
  } else if (scope && rule) await markOverrideReady(scope, rule.token);
  queueCaptureUpdate(tabId, { connections: true });
  return { ok };
}

chrome.runtime.onMessage.addListener(
  /** @param {WorkerMessage | undefined} message */ (
    message,
    sender,
    sendResponse,
  ) => {
    if (message?.type === "arm-response-override") {
      armResponseOverride(message, sender).then(sendResponse, () =>
        sendResponse({ ok: false }),
      );
      return true;
    }

    if (message?.type === "get-saved-response-override") {
      getSavedResponseOverride(message, sender).then(sendResponse, () =>
        sendResponse({ saved: null }),
      );
      return true;
    }

    if (message?.type === "get-response-override-status") {
      if (!isOverridePanel(sender, message.tabId)) {
        sendResponse({ overrides: [] });
        return false;
      }
      getResponseOverrideStatus(message.tabId).then(sendResponse, () =>
        sendResponse({ overrides: [] }),
      );
      return true;
    }

    if (message?.type === "set-response-override-enabled") {
      const { tabId, token, enabled } = message;
      if (
        !isOverridePanel(sender, tabId) ||
        typeof token !== "string" ||
        typeof enabled !== "boolean"
      ) {
        sendResponse({ ok: false });
        return false;
      }
      updatePersistentOverride(tabId, token, { enabled }).then(
        sendResponse,
        () => sendResponse({ ok: false }),
      );
      return true;
    }

    if (message?.type === "update-response-override") {
      const { tabId, token, resultBody } = message;
      if (
        !isOverridePanel(sender, tabId) ||
        typeof token !== "string" ||
        typeof resultBody !== "string" ||
        resultBody.length > MAX_OVERRIDE_BODY_CHARACTERS
      ) {
        sendResponse({ ok: false });
        return false;
      }
      updatePersistentOverride(tabId, token, { resultBody }).then(
        sendResponse,
        () => sendResponse({ ok: false }),
      );
      return true;
    }

    if (message?.type === "delete-response-override") {
      const { tabId, token } = message;
      if (!isOverridePanel(sender, tabId) || typeof token !== "string") {
        sendResponse({ ok: false });
        return false;
      }
      deleteOverride(tabId, token).then(sendResponse, () =>
        sendResponse({ ok: false }),
      );
      return true;
    }

    if (message?.type === "get-reload-override") {
      const scope = readOverrideDocument(sender, extensionId);
      if (!scope) {
        sendResponse({ rules: [] });
        return false;
      }
      Promise.resolve(reloadOverrides.lookup(scope)).then(sendResponse, () =>
        sendResponse({ rules: [] }),
      );
      return true;
    }

    if (message?.type === "override-reload-readiness") {
      const scope = readOverrideDocument(sender, extensionId);
      if (
        !scope ||
        typeof message.token !== "string" ||
        typeof message.ready !== "boolean" ||
        (message.revision !== undefined &&
          !Number.isSafeInteger(message.revision))
      ) {
        sendResponse({ ok: false });
        return false;
      }
      markOverrideReady(
        scope,
        message.token,
        message.ready,
        message.revision,
      ).then(
        (ok) => sendResponse({ ok }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }

    if (message?.type === "override-reload-consumed") {
      const scope = readOverrideDocument(sender, extensionId);
      if (!scope || typeof message.token !== "string") {
        sendResponse({ ok: false });
        return false;
      }
      Promise.resolve(reloadOverrides.consume(scope, message.token)).then(
        (ok) => {
          if (ok) {
            overrideReadiness.clear(scope.tabId, message.token);
            queueCaptureUpdate(scope.tabId, { connections: true });
          }
          sendResponse({ ok });
        },
        () => sendResponse({ ok: false }),
      );
      return true;
    }

    if (message?.type === "ws-event") {
      const tabId = sender.tab?.id;

      if (typeof tabId !== "number") {
        sendResponse({ ok: false });
        return false;
      }

      const frameId = sender.frameId ?? 0;
      const documentId = sender.documentId ?? null;
      if (message.payload.eventType === "override-state") {
        const socketKey = makeSocketKey(
          frameId,
          message.payload.id,
          documentId,
        );
        const ok = updateOverrideSource(
          tabId,
          socketKey,
          message.payload.overrideSourceMessageId,
        );
        sendResponse({ ok });
        return false;
      }
      const { socketStore, socketKey, record } = getSocketRecord(
        tabId,
        frameId,
        message.payload.id,
        documentId,
      );
      /** @type {Extract<WorkerMessage, {type: "ws-event"}>["payload"]} */
      const event =
        record.documentEnded && message.payload.state !== "CLOSED"
          ? { ...message.payload, state: "CLOSED", eventType: record.eventType }
          : message.payload;
      const overrideSourceMessageId =
        (event.state ?? record.state) === "OPEN"
          ? (record.overrideSourceMessageId ?? null)
          : null;

      socketStore.set(socketKey, {
        ...record,
        ...event,
        history: record.history,
        savedOverrides: record.savedOverrides,
        reloadDocument:
          readOverrideDocument(sender, extensionId) ?? record.reloadDocument,
        frameId,
        documentId,
        documentEnded: record.documentEnded,
        overrideSourceMessageId,
        tabId,
        updatedAt: new Date().toISOString(),
      });
      queueCaptureUpdate(tabId, {
        connections: true,
        socketKey:
          overrideSourceMessageId !== record.overrideSourceMessageId
            ? socketKey
            : undefined,
      });

      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "ws-message") {
      const tabId = sender.tab?.id;

      if (typeof tabId !== "number") {
        sendResponse({ ok: false });
        return false;
      }

      const frameId = sender.frameId ?? 0;
      const { socketStore, socketKey, record } = getSocketRecord(
        tabId,
        frameId,
        message.payload.socketId,
        sender.documentId ?? null,
      );
      record.history.add(message.payload);

      socketStore.set(socketKey, {
        ...record,
        frameId,
        tabId,
        url: record.url || message.payload.url || "",
        lastMessageAt: message.payload.timestamp,
        updatedAt: new Date().toISOString(),
      });
      queueCaptureUpdate(tabId, { socketKey });

      sendResponse({ ok: true });
      return false;
    }

    if (message?.type === "get-sockets") {
      const socketStore = socketsByTab.get(message.tabId);
      const sockets = socketStore
        ? Array.from(socketStore.values())
            .filter(hasWampSubprotocol)
            .map(toSocketSummary)
        : [];

      /** @type {CaptureResponses["get-sockets"]} */
      const response = { sockets };
      sendResponse(response);
      return false;
    }

    if (message?.type === "get-socket-detail") {
      const socketStore = socketsByTab.get(message.tabId);
      const socketKey = makeSocketKey(
        message.frameId ?? 0,
        message.socketId,
        message.documentId,
      );
      const socket = socketStore?.get(socketKey) || null;

      if (!socket || !hasWampSubprotocol(socket)) {
        sendResponse({ socket: null });
        return false;
      }

      const { history, savedOverrides, reloadDocument, ...details } = socket;
      /** @type {CaptureResponses["get-socket-detail"]} */
      const response = {
        socket: {
          ...details,
          messages: history.toArray(),
          messageCount: history.size,
        },
      };
      sendResponse(response);
      return false;
    }

    if (message?.type === "clear-messages") {
      if (!Number.isInteger(message.tabId)) {
        sendResponse({ ok: false });
        return false;
      }

      const cleared = reloadOverrides.clear(message.tabId, true);
      const socketStore = socketsByTab.get(message.tabId);
      socketStore?.forEach((socket, key) => {
        socketStore.set(key, {
          ...socket,
          history: new FrameHistory(),
          savedOverrides: new Map(),
          lastMessageAt: "",
        });
      });
      queueCaptureUpdate(message.tabId, { allMessages: true });
      if (cleared) {
        cleared.then(
          () => sendResponse({ ok: true }),
          () => sendResponse({ ok: false }),
        );
        return true;
      }
      sendResponse({ ok: true });
      return false;
    }

    return false;
  },
);

chrome.webNavigation.onCommitted.addListener((details) => {
  if (details.documentLifecycle && details.documentLifecycle !== "active")
    return;
  if (details.frameId === 0) {
    overrideReadiness.navigate(details.tabId, details.documentId);
    commitOverridePage(reloadOverrides, details);
    socketsByTab.set(details.tabId, new Map());
    queueCaptureUpdate(details.tabId, { connections: true });
    return;
  }

  if (!details.documentId) return;

  const socketStore = socketsByTab.get(details.tabId);
  socketStore?.forEach((socket, key) => {
    if (
      socket.frameId !== details.frameId ||
      !socket.documentId ||
      socket.documentId === details.documentId ||
      socket.documentEnded
    )
      return;

    /** @type {Partial<SocketRecord>} */
    const close =
      socket.state === "CLOSED"
        ? {}
        : {
            state: "CLOSED",
            eventType: "navigation",
            updatedAt: new Date().toISOString(),
          };
    socketStore.set(key, {
      ...socket,
      ...close,
      documentEnded: true,
      overrideSourceMessageId: null,
      savedOverrides: new Map(),
    });
    if (socket.state !== "CLOSED")
      queueCaptureUpdate(details.tabId, {
        connections: true,
        socketKey: socket.overrideSourceMessageId != null ? key : undefined,
      });
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  socketsByTab.delete(tabId);
  overrideReadiness.clear(tabId);
  Promise.resolve(reloadOverrides.clear(tabId)).catch(() => {
    console.warn("WAMP Inspector: could not clear the closed tab's override.");
  });
});
