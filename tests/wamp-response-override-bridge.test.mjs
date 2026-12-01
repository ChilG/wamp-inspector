import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { StoredReloadOverrides } from "../src/capture/reload-override-storage.js";

const runtimeId = "inspector-test";
const extensionUrl = `chrome-extension://${runtimeId}/`;
const panel = { id: runtimeId, url: `${extensionUrl}src/devtools/panel.html` };
const frame = { tab: { id: 7 }, frameId: 3, documentId: "embed-document" };
const arm = {
  type: "arm-response-override",
  tabId: frame.tab.id,
  frameId: frame.frameId,
  documentId: frame.documentId,
  socketId: 2,
  callMessageId: 11,
  resultMessageId: 12,
};
const instruction = {
  type: arm.type,
  socketId: arm.socketId,
  callMessageId: arm.callMessageId,
  resultMessageId: arm.resultMessageId,
};
const getSaved = { ...arm, type: "get-saved-response-override" };
const resultBody = JSON.stringify([["edited"], { score: 25 }]);
const oversizedBody = "[]".padEnd(1_048_577);

let workerId = 0;

async function openWorker({ state = "OPEN", result = {}, session } = {}) {
  let receive;
  let navigate;
  const routed = [];
  const event = { addListener() {} };
  globalThis.chrome = {
    ...(session ? { storage: { session } } : {}),
    runtime: {
      id: runtimeId,
      getURL: (path) => `${extensionUrl}${path}`,
      onMessage: { addListener: (listener) => (receive = listener) },
      onConnect: event,
    },
    tabs: {
      onRemoved: event,
      async sendMessage(...args) {
        routed.push(args);
        return { ok: true };
      },
    },
    webNavigation: {
      onCommitted: { addListener: (listener) => (navigate = listener) },
    },
  };
  await import(`../src/capture/background.js?override-bridge=${++workerId}`);

  function send(message, sender = panel) {
    let response;
    let resolve;
    const reply = new Promise((callback) => (resolve = callback));
    const asynchronous = receive(message, sender, (value) => {
      response = value;
      resolve(value);
    });
    return asynchronous ? reply : response;
  }

  send(
    {
      type: "ws-event",
      payload: {
        id: arm.socketId,
        state,
        protocol: "wamp.2.json",
        eventType: "open",
      },
    },
    frame,
  );
  send(
    {
      type: "ws-message",
      payload: {
        socketId: arm.socketId,
        messageId: arm.callMessageId,
        direction: "sent",
        parsed: [48, 34, {}, "demo.read"],
      },
    },
    frame,
  );
  send(
    {
      type: "ws-message",
      payload: {
        socketId: arm.socketId,
        messageId: arm.resultMessageId,
        direction: "received",
        parsed: [50, 34, {}, ["sample"]],
        ...result,
      },
    },
    frame,
  );
  return { routed, send, navigate };
}

const overrideDocument = {
  tabId: arm.tabId,
  documentId: arm.documentId,
  frameId: arm.frameId,
  pageUrl: "https://fixture.invalid/",
  frameUrl: "https://fixture.invalid/embed",
};

async function openWorkerWithPersistentOverride(t) {
  t.after(() => delete globalThis.chrome);
  const items = new Map();
  const session = {
    async get(key) {
      return items.has(key) ? { [key]: structuredClone(items.get(key)) } : {};
    },
    async set(update) {
      for (const [key, value] of Object.entries(update))
        items.set(key, structuredClone(value));
    },
    async remove(key) {
      items.delete(key);
    },
  };
  const stored = new StoredReloadOverrides(session);
  const attempt = await stored.begin(overrideDocument);
  const rule = {
    token: attempt.token,
    endpoint: "wss://fixture.invalid/wamp",
    procedure: "demo.read",
    topic: null,
    resultBody,
    persistent: { enabled: true, revision: 0 },
  };
  await attempt.finish(true, rule);

  const worker = await openWorker({ session });
  return {
    ...worker,
    rule,
    readStatus: () =>
      worker.send({ type: "get-response-override-status", tabId: arm.tabId }),
    readStored: () =>
      new StoredReloadOverrides(session).inspect(arm.tabId, rule.token),
  };
}

test("switches a persistent override on and off in storage and in the source document", async (t) => {
  const { routed, send, rule, readStatus, readStored } =
    await openWorkerWithPersistentOverride(t);
  const changes = [
    { enabled: false, revision: 1, state: "disabled" },
    { enabled: true, revision: 2, state: "waiting-call" },
  ];

  for (const { enabled, revision, state } of changes) {
    assert.deepEqual(
      await send({
        type: "set-response-override-enabled",
        tabId: arm.tabId,
        token: rule.token,
        enabled,
      }),
      { ok: true },
    );
    const { overrides } = await readStatus();
    assert.equal(overrides[0]?.token, rule.token);
    assert.equal(overrides[0]?.state, state);
    const saved = { ...rule, persistent: { enabled, revision } };
    assert.deepEqual((await readStored())?.rule, saved);
    assert.deepEqual(routed.at(-1), [
      arm.tabId,
      { type: "sync-persistent-override", rule: saved },
      { documentId: arm.documentId },
    ]);
  }
});

test("updates only a valid persistent rule body and retains the disabled state", async (t) => {
  const { routed, send, rule, readStored } =
    await openWorkerWithPersistentOverride(t);
  const target = { tabId: arm.tabId, token: rule.token };
  await send({
    ...target,
    type: "set-response-override-enabled",
    enabled: false,
  });

  const update = {
    ...target,
    type: "update-response-override",
    resultBody: '[["updated"]]',
  };
  for (const [request, sender] of [
    [{ ...update, resultBody: '[["missing kwargs object"],[]]' }, panel],
    [{ ...update, token: crypto.randomUUID() }, panel],
    [update, { ...panel, url: `${extensionUrl}src/popup/popup.html` }],
  ]) {
    assert.deepEqual(await send(request, sender), { ok: false });
  }

  assert.equal((await readStored()).rule.resultBody, rule.resultBody);
  assert.deepEqual(await send(update), { ok: true });
  const saved = {
    ...rule,
    resultBody: update.resultBody,
    persistent: { enabled: false, revision: 2 },
  };
  assert.deepEqual((await readStored()).rule, saved);
  assert.deepEqual(routed.at(-1), [
    arm.tabId,
    { type: "sync-persistent-override", rule: saved },
    { documentId: arm.documentId },
  ]);
});

test("deletes a persistent override and rejects a late readiness report", async (t) => {
  const { routed, send, rule, readStatus, readStored } =
    await openWorkerWithPersistentOverride(t);
  const readiness = {
    type: "override-reload-readiness",
    token: rule.token,
    ready: true,
    revision: rule.persistent.revision,
  };
  const sender = {
    ...frame,
    id: runtimeId,
    url: overrideDocument.frameUrl,
    tab: { ...frame.tab, url: overrideDocument.pageUrl },
  };
  assert.deepEqual(await send(readiness, sender), { ok: true });
  assert.equal((await readStatus()).overrides[0]?.state, "waiting-call");

  assert.deepEqual(
    await send({
      type: "delete-response-override",
      tabId: arm.tabId,
      token: rule.token,
    }),
    { ok: true },
  );
  assert.deepEqual(await readStatus(), { overrides: [] });
  assert.equal(await readStored(), null);
  assert.deepEqual(routed, [
    [
      arm.tabId,
      {
        type: "sync-persistent-override",
        rule: { ...rule, persistent: { enabled: false, revision: 1 } },
      },
      { documentId: arm.documentId },
    ],
  ]);
  assert.deepEqual(await send(readiness, sender), { ok: false });
});

test("rejects persistent override edits for an unknown token without changing the saved rule", async (t) => {
  const { routed, send, rule, readStatus, readStored } =
    await openWorkerWithPersistentOverride(t);
  const target = { tabId: arm.tabId, token: crypto.randomUUID() };
  const before = await readStatus();

  assert.deepEqual(
    await send({
      ...target,
      type: "set-response-override-enabled",
      enabled: false,
    }),
    { ok: false },
  );
  assert.deepEqual(
    await send({ ...target, type: "delete-response-override" }),
    {
      ok: false,
    },
  );
  assert.deepEqual(await readStatus(), before);
  assert.deepEqual((await readStored())?.rule, rule);
  assert.deepEqual(routed, []);
});

test("only the panel can arm a retained CALL and RESULT in the selected document", async (t) => {
  t.after(() => delete globalThis.chrome);
  const { routed, send } = await openWorker();
  for (const [message, sender] of [
    [arm, { ...panel, id: "other-extension" }],
    [arm, { ...panel, url: `${extensionUrl}src/popup/popup.html` }],
    [{ ...arm, documentId: "other-document" }, panel],
    [{ ...arm, frameId: frame.frameId + 1 }, panel],
    [{ ...arm, resultMessageId: 999 }, panel],
    [{ ...arm, callMessageId: "11" }, panel],
    [{ ...arm, resultBody: [[], {}] }, panel],
    [{ ...arm, resultBody: oversizedBody }, panel],
  ]) {
    assert.deepEqual(await send(message, sender), { ok: false });
  }
  assert.deepEqual(routed, []);

  assert.deepEqual(await send({ ...arm, payload: [50, 1, {}, []] }), {
    ok: true,
  });
  assert.deepEqual(await send({ ...arm, resultBody }), { ok: true });
  assert.deepEqual(routed, [
    [frame.tab.id, instruction, { documentId: frame.documentId }],
    [
      frame.tab.id,
      { ...instruction, resultBody },
      { documentId: frame.documentId },
    ],
  ]);

  chrome.tabs.sendMessage = async () => {
    throw new Error("Document no longer exists");
  };
  assert.deepEqual(await send(arm), { ok: false });
});

test("the worker rejects closed connections, unrelated, progressive, and overridden replies", async (t) => {
  t.after(() => delete globalThis.chrome);
  for (const options of [
    { state: "CLOSED" },
    { result: { parsed: [50, 35, {}, []] } },
    { result: { parsed: [50, 34, { progress: true }, []] } },
    { result: { overridden: true } },
  ]) {
    const { routed, send } = await openWorker(options);
    assert.deepEqual(await send(arm), { ok: false });
    assert.deepEqual(routed, []);
  }
});

test("accepts a standalone Inspector only for its source tab", async (t) => {
  t.after(() => delete globalThis.chrome);
  const { routed, send } = await openWorker();
  const standalone = {
    ...panel,
    frameId: 0,
    tab: { id: 20 },
    url: `${panel.url}?tabId=7&frameId=3&socketId=2&documentId=embed-document`,
  };
  for (const sender of [
    { ...standalone, id: "other-extension" },
    { ...standalone, frameId: 1 },
    { ...standalone, tab: undefined },
    { ...standalone, url: standalone.url.replace("tabId=7", "tabId=70") },
    {
      ...standalone,
      url: standalone.url.replace("panel.html?", "panel.html-copy?"),
    },
  ]) {
    assert.deepEqual(await send(arm, sender), { ok: false });
  }
  assert.deepEqual(routed, []);
  assert.deepEqual(await send({ ...arm, resultBody }, standalone), {
    ok: true,
  });
  assert.deepEqual(await send(getSaved, standalone), { saved: { resultBody } });
});

test("retains only accepted override configurations and only exposes them to the panel", async (t) => {
  t.after(() => delete globalThis.chrome);
  const { send } = await openWorker();
  assert.deepEqual(await send(getSaved), { saved: null });
  assert.deepEqual(await send(arm), { ok: true });
  assert.deepEqual(await send(getSaved), { saved: { resultBody: null } });
  assert.deepEqual(await send({ ...arm, resultBody }), { ok: true });
  assert.deepEqual(await send(getSaved), { saved: { resultBody } });

  chrome.tabs.sendMessage = async () => ({ ok: false });
  assert.deepEqual(await send({ ...arm, resultBody: "[]" }), { ok: false });
  assert.deepEqual(await send(getSaved), { saved: { resultBody } });
  for (const [request, sender] of [
    [getSaved, { ...panel, id: "different-extension" }],
    [getSaved, { ...panel, url: `${extensionUrl}src/popup/popup.html` }],
    [{ ...getSaved, tabId: arm.tabId + 1 }, panel],
    [{ ...getSaved, frameId: arm.frameId + 1 }, panel],
    [{ ...getSaved, socketId: arm.socketId + 1 }, panel],
    [{ ...getSaved, documentId: "different-document" }, panel],
    [{ ...getSaved, resultMessageId: 999 }, panel],
  ]) {
    assert.deepEqual(await send(request, sender), { saved: null });
  }

  send(
    {
      type: "ws-event",
      payload: { id: arm.socketId, state: "CLOSED", eventType: "close" },
    },
    frame,
  );
  assert.deepEqual(await send(getSaved), { saved: { resultBody } });
  const { socket } = send({ ...getSaved, type: "get-socket-detail" });
  assert.equal(JSON.stringify(socket).includes("edited"), false);
});

test("pending override acknowledgements preserve newer captures and do not outlive capture resets", async (t) => {
  t.after(() => delete globalThis.chrome);
  const { send, navigate } = await openWorker();
  const pending = [];
  chrome.tabs.sendMessage = () =>
    new Promise((resolve) => pending.push(() => resolve({ ok: true })));

  const first = send({ ...arm, resultBody: "[]" });
  const second = send({ ...arm, resultBody });
  send(
    {
      type: "ws-message",
      payload: {
        socketId: arm.socketId,
        messageId: 13,
        direction: "received",
        parsed: [36, 1, 1, {}],
        timestamp: "2026-11-23T09:00:00.000Z",
      },
    },
    frame,
  );
  pending[1]();
  assert.deepEqual(await second, { ok: true });
  pending[0]();
  assert.deepEqual(await first, { ok: true });
  assert.deepEqual(await send(getSaved), { saved: { resultBody } });
  assert.equal(
    send({ ...getSaved, type: "get-socket-detail" }).socket.lastMessageAt,
    "2026-11-23T09:00:00.000Z",
  );

  const stale = send(arm);
  navigate({
    tabId: arm.tabId,
    frameId: arm.frameId,
    documentId: "new-document",
  });
  assert.deepEqual(await send(getSaved), { saved: null });
  pending[2]();
  assert.deepEqual(await stale, { ok: true });
  assert.deepEqual(await send(getSaved), { saved: null });

  const { send: sendFresh } = await openWorker();
  assert.deepEqual(await sendFresh({ ...arm, resultBody }), { ok: true });
  const freshAck = Promise.withResolvers();
  chrome.tabs.sendMessage = () => freshAck.promise;
  const pendingClear = sendFresh(arm);
  sendFresh({ type: "clear-messages", tabId: arm.tabId });
  assert.deepEqual(await sendFresh(getSaved), { saved: null });
  freshAck.resolve({ ok: true });
  assert.deepEqual(await pendingClear, { ok: true });
  assert.deepEqual(await sendFresh(getSaved), { saved: null });
});

test("saved configurations stay bounded by count and body size within a socket", async (t) => {
  t.after(() => delete globalThis.chrome);
  const { send } = await openWorker();

  async function saveSample(requestId, configuredBody) {
    const callMessageId = requestId * 2 + arm.resultMessageId;
    const resultMessageId = callMessageId + 1;
    const source = { callMessageId, resultMessageId };
    for (const [messageId, direction, parsed] of [
      [callMessageId, "sent", [48, requestId, {}, "demo.read"]],
      [resultMessageId, "received", [50, requestId, {}, ["sample"]]],
    ]) {
      send(
        {
          type: "ws-message",
          payload: { socketId: arm.socketId, messageId, direction, parsed },
        },
        frame,
      );
    }
    assert.deepEqual(
      await send({ ...arm, ...source, resultBody: configuredBody }),
      { ok: true },
    );
    return { ...getSaved, ...source };
  }

  assert.deepEqual(await send(arm), { ok: true });
  let latest;
  for (let index = 1; index <= 64; index++) latest = await saveSample(index);
  assert.deepEqual(await send(getSaved), { saved: null });
  assert.deepEqual(await send(latest), { saved: { resultBody: null } });

  const fullBody = JSON.stringify([["x".repeat(1_048_570)]]);
  const oldestLarge = await saveSample(65, fullBody);
  for (let index = 66; index <= 69; index++)
    latest = await saveSample(index, fullBody);
  assert.deepEqual(await send(oldestLarge), { saved: null });
  assert.equal((await send(latest)).saved.resultBody.length, fullBody.length);
});

test("the worker publishes armed source changes and clears them on navigation", async (t) => {
  t.after(() => delete globalThis.chrome);
  const { send, navigate } = await openWorker();
  const reportSource = (overrideSourceMessageId, sender = frame) =>
    send(
      {
        type: "ws-event",
        payload: {
          id: arm.socketId,
          eventType: "override-state",
          overrideSourceMessageId,
        },
      },
      sender,
    );
  const detail = () =>
    send({
      type: "get-socket-detail",
      tabId: arm.tabId,
      socketId: arm.socketId,
      frameId: arm.frameId,
      documentId: arm.documentId,
    }).socket;

  assert.deepEqual(reportSource(arm.callMessageId), { ok: true });
  assert.equal(detail().overrideSourceMessageId, arm.callMessageId);
  assert.equal(detail().eventType, "open");
  const { sockets } = send({ type: "get-sockets", tabId: arm.tabId });
  assert.equal(sockets[0].overrideSourceMessageId, arm.callMessageId);
  assert.deepEqual(reportSource(-1), { ok: false });
  assert.deepEqual(reportSource(999, { ...frame, documentId: "other" }), {
    ok: false,
  });
  assert.equal(detail().overrideSourceMessageId, arm.callMessageId);

  assert.deepEqual(reportSource(null), { ok: true });
  assert.equal(detail().overrideSourceMessageId, null);
  reportSource(arm.callMessageId);
  navigate({
    tabId: arm.tabId,
    frameId: arm.frameId,
    documentId: "new-document",
  });
  assert.equal(detail().state, "CLOSED");
  assert.equal(detail().overrideSourceMessageId, null);
  assert.deepEqual(reportSource(arm.callMessageId), { ok: false });
});

test("the content script sends capture IDs and optional edited body on its detached channel", () => {
  const window = new EventTarget();
  const document = new EventTarget();
  const overrideChannel = new EventTarget();
  const commands = [];
  let receive;
  const filename = fileURLToPath(
    new URL("../src/capture/content-script.js", import.meta.url),
  );
  runInNewContext(
    readFileSync(filename, "utf8"),
    {
      window,
      document,
      CustomEvent,
      chrome: {
        runtime: {
          id: runtimeId,
          onMessage: { addListener: (listener) => (receive = listener) },
        },
      },
    },
    { filename },
  );

  function send(message = instruction, sender = { id: runtimeId }) {
    let response;
    receive(message, sender, (value) => (response = structuredClone(value)));
    return response;
  }

  assert.deepEqual(send(), { ok: false });
  const connect = new Event("wamp-inspector:override-channel");
  Object.defineProperty(connect, "relatedTarget", { value: overrideChannel });
  document.dispatchEvent(connect);
  assert.deepEqual(send(), { ok: false });

  overrideChannel.addEventListener("wamp-inspector:arm", (event) => {
    commands.push(JSON.parse(event.detail));
    event.preventDefault();
  });
  assert.equal(send(instruction, { id: "different-extension" }), undefined);
  assert.equal(send(instruction, { id: runtimeId, tab: frame.tab }), undefined);
  assert.deepEqual(send({ ...instruction, resultMessageId: -1 }), {
    ok: false,
  });
  assert.deepEqual(send({ ...instruction, resultBody: [[], {}] }), {
    ok: false,
  });
  assert.deepEqual(send({ ...instruction, resultBody: oversizedBody }), {
    ok: false,
  });
  assert.deepEqual(send({ ...instruction, payload: ["injected"] }), {
    ok: true,
  });
  assert.deepEqual(send({ ...instruction, resultBody }), { ok: true });
  assert.deepEqual(commands, [
    [arm.socketId, arm.callMessageId, arm.resultMessageId],
    [arm.socketId, arm.callMessageId, arm.resultMessageId, resultBody],
  ]);
});
