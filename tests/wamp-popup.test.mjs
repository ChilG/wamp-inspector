import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const filename = fileURLToPath(
  new URL("../src/popup/popup.js", import.meta.url),
);
const script = readFileSync(filename, "utf8");
const siteTab = {
  id: 7,
  windowId: 3,
  title: "Example site",
  url: "https://example.test/",
};

function setup({
  tabs = [siteTab],
  sockets = [],
  available = true,
  queryFailed = false,
  createFailed = false,
  pending,
} = {}) {
  const elements = new Map();
  const snapshotRequests = [];
  const availabilityRequests = [];
  const createRequests = [];
  function element() {
    const listeners = new Map();
    return {
      textContent: "",
      dataset: {},
      children: [],
      setAttribute(name, value) {
        this[name] = value;
      },
      addEventListener(event, listener) {
        listeners.set(event, listener);
      },
      click() {
        return listeners.get("click")?.();
      },
      append(...children) {
        this.children.push(...children);
      },
      replaceChildren(...children) {
        this.children = children;
      },
    };
  }
  const document = {
    createElement: element,
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, element());
      return elements.get(selector);
    },
  };
  const chrome = {
    tabs: {
      async query() {
        return tabs;
      },
      async create(request) {
        createRequests.push({ ...request });
        if (createFailed) throw new Error("Could not create tab");
      },
      async sendMessage(tabId, message, { frameId }) {
        availabilityRequests.push([tabId, message.type, frameId]);
        if (!available) throw new Error("Receiving end does not exist");
        return { available: true };
      },
    },
    runtime: {
      getURL(path) {
        return "chrome-extension://extension-id/" + path;
      },
      async sendMessage({ type, tabId }) {
        snapshotRequests.push([type, tabId]);
        if (queryFailed) throw new Error("Capture worker unavailable");
        if (pending) await pending;
        return { sockets };
      },
    },
  };
  runInNewContext(script, { document, chrome, URL }, { filename });
  return {
    elements,
    snapshotRequests,
    availabilityRequests,
    createRequests,
    refresh: () => elements.get("#check-tab").click(),
    open: (index) =>
      elements.get("#connection-list").children[index].children[0].click(),
  };
}

const connection = {
  id: 1,
  frameId: 4,
  documentId: "first-document",
  url: "wss://example.test/wamp",
  createdAt: "2026-11-20T07:21:21.000Z",
  lastMessageAt: "",
  messageCount: 0,
  state: "OPEN",
};

test("opens the requested connection even when the endpoint and socket ID match", async () => {
  const popup = setup({
    sockets: [
      {
        ...connection,
        frameId: 5,
        documentId: "second-document",
        state: "CLOSED",
      },
      connection,
    ],
  });
  await setImmediate();
  await popup.open(0);
  await popup.open(1);
  assert.deepEqual(popup.createRequests, [
    {
      url: "chrome-extension://extension-id/src/devtools/panel.html?tabId=7&frameId=4&socketId=1&documentId=first-document",
      windowId: 3,
      openerTabId: 7,
    },
    {
      url: "chrome-extension://extension-id/src/devtools/panel.html?tabId=7&frameId=5&socketId=1&documentId=second-document",
      windowId: 3,
      openerTabId: 7,
    },
  ]);
});

test("reports a failed tab launch and lets the user retry", async () => {
  const popup = setup({ sockets: [connection], createFailed: true });
  await setImmediate();
  await popup.open(0);
  assert.equal(
    popup.elements.get("#open-error").textContent,
    "Could not open WAMP Inspector. Try again.",
  );
  await popup.open(0);
  assert.equal(popup.createRequests.length, 2);
});

test("offers no connection links when no connection is captured", async () => {
  const popup = setup();
  await setImmediate();
  assert.equal(popup.elements.get("#connection-list").children.length, 0);
  assert.equal(popup.elements.get("#connection-section").hidden, true);
});

test("checks automatically and summarizes the retained WAMP activity across the current tab", async () => {
  const newest = "2026-11-20T07:21:45.000Z";
  const popup = setup({
    sockets: [
      {
        state: "OPEN",
        messageCount: 20,
        lastMessageAt: "2026-11-20T07:21:21.000Z",
      },
      { state: "CLOSED", messageCount: 5, lastMessageAt: newest },
      { state: "OPEN", messageCount: 0, lastMessageAt: "" },
    ],
  });
  await setImmediate();
  const { elements, snapshotRequests, availabilityRequests } = popup;
  assert.deepEqual(snapshotRequests, [["get-sockets", 7]]);
  assert.deepEqual(availabilityRequests, []);
  assert.equal(elements.get("#tab-name").textContent, siteTab.title);
  assert.equal(elements.get("#tab-url").textContent, siteTab.url);
  assert.equal(elements.get("#tab-name").title, siteTab.title);
  assert.equal(elements.get("#tab-url").title, siteTab.url);
  assert.equal(elements.get("#capture-status").textContent, "WAMP connected");
  assert.equal(elements.get("#tab-summary").hidden, false);
  assert.equal(elements.get("#open-count").textContent, "2");
  assert.equal(elements.get("#message-count").textContent, "25");
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  assert.equal(
    elements.get("#last-message").textContent,
    clock.format(Date.parse(newest)),
  );
});

test("shows zero activity only when the tab can be inspected", async () => {
  const empty = setup();
  const unavailable = setup({ available: false });
  const noTab = setup({ tabs: [] });
  const error = setup({ queryFailed: true });
  const malformed = setup({ sockets: null });
  await setImmediate();
  assert.deepEqual(empty.availabilityRequests, [
    [7, "capture-availability", 0],
  ]);
  assert.equal(
    empty.elements.get("#capture-status").textContent,
    "No WAMP detected",
  );
  assert.equal(empty.elements.get("#open-count").textContent, "0");
  assert.equal(empty.elements.get("#message-count").textContent, "0");
  assert.equal(empty.elements.get("#last-message").textContent, "—");
  assert.equal(
    unavailable.elements.get("#capture-status").textContent,
    "Unavailable on this page",
  );
  assert.equal(
    noTab.elements.get("#capture-status").textContent,
    "No active tab",
  );
  assert.deepEqual(noTab.snapshotRequests, []);
  assert.equal(
    error.elements.get("#capture-status").textContent,
    "Could not check this tab",
  );
  assert.equal(
    malformed.elements.get("#capture-status").textContent,
    "Could not check this tab",
  );
  for (const popup of [unavailable, noTab, error, malformed]) {
    assert.equal(popup.elements.get("#tab-summary").hidden, true);
  }
});

test("does not overlap a request when Refresh is pressed during the automatic check", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { elements, refresh, snapshotRequests } = setup({
    pending: promise,
    sockets: [{ state: "CONNECTING", messageCount: 0, lastMessageAt: "" }],
  });
  await setImmediate();
  assert.equal(elements.get("#check-tab")["aria-disabled"], "true");
  await refresh();
  assert.equal(snapshotRequests.length, 1);
  resolve();
  await setImmediate();
  assert.equal(
    elements.get("#capture-status").textContent,
    "Connecting to WAMP",
  );
  assert.equal(elements.get("#check-tab")["aria-disabled"], "false");
});

test("refreshes after a connection closes and preserves its activity in the summary", async () => {
  const sockets = [
    { state: "OPEN", messageCount: 1, lastMessageAt: "invalid timestamp" },
  ];
  const { elements, refresh, snapshotRequests } = setup({ sockets });
  await setImmediate();
  assert.equal(elements.get("#capture-status").textContent, "WAMP connected");
  sockets[0] = { ...sockets[0], state: "CLOSED" };
  await refresh();
  assert.equal(snapshotRequests.length, 2);
  assert.equal(
    elements.get("#capture-status").textContent,
    "No open WAMP connections",
  );
  assert.equal(elements.get("#open-count").textContent, "0");
  assert.equal(elements.get("#message-count").textContent, "1");
  assert.equal(elements.get("#last-message").textContent, "—");
});
