import assert from "node:assert/strict";
import { test } from "node:test";
import {
  observeTabTarget,
  readPanelTarget,
} from "../src/devtools/panel-target.js";

test("uses the inspected tab in DevTools and validates standalone targets", () => {
  const search = "?tabId=7&frameId=0&socketId=2";
  assert.deepEqual(readPanelTarget(9, search), { kind: "devtools", tabId: 9 });
  assert.deepEqual(readPanelTarget(undefined, search), {
    kind: "tab",
    tabId: 7,
    socket: { id: 2, frameId: 0, documentId: null },
  });
  assert.deepEqual(readPanelTarget(undefined, search + "&documentId=doc-123"), {
    kind: "tab",
    tabId: 7,
    socket: { id: 2, frameId: 0, documentId: "doc-123" },
  });
  for (const invalid of ["", "-1", "1.5", "1e2", "9007199254740992"]) {
    assert.equal(
      readPanelTarget(undefined, search.replace("tabId=7", "tabId=" + invalid)),
      null,
    );
  }
  assert.equal(readPanelTarget(undefined, "?frameId=0&socketId=2"), null);
});

function eventSource() {
  const listeners = new Set();
  return {
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
    emit: (...args) => {
      for (const listener of listeners) listener(...args);
    },
  };
}

function setup(get) {
  const onUpdated = eventSource();
  const onRemoved = eventSource();
  const onReplaced = eventSource();
  const onCommitted = eventSource();
  const events = [];
  const { ready, stop } = observeTabTarget(
    7,
    {
      onUrl: (url) => events.push(["url", url]),
      onNavigate: (url) => events.push(["navigate", url]),
      onClosed: () => events.push(["closed"]),
    },
    {
      tabs: { get, onUpdated, onRemoved, onReplaced },
      webNavigation: { onCommitted },
    },
  );
  return { events, ready, stop, onUpdated, onRemoved, onReplaced, onCommitted };
}

test("tracks the source, ignores other tabs and frames, and stops on close", async () => {
  const source = setup(async (tabId) => ({
    url: "https://example.test/" + tabId,
  }));
  assert.equal(await source.ready, true);
  source.onUpdated.emit(8, { url: "unrelated" });
  source.onUpdated.emit(7, { url: "https://example.test/7#route" });
  source.onCommitted.emit({ tabId: 7, frameId: 1, url: "unrelated" });
  source.onCommitted.emit({
    tabId: 7,
    frameId: 0,
    documentLifecycle: "prerender",
    url: "unrelated",
  });
  source.onCommitted.emit({
    tabId: 7,
    frameId: 0,
    url: "https://example.test/7#route",
  });
  source.onRemoved.emit(8);
  source.onRemoved.emit(7);
  source.onUpdated.emit(7, { url: "too late" });
  source.onRemoved.emit(7);
  assert.deepEqual(source.events, [
    ["url", "https://example.test/7"],
    ["url", "https://example.test/7#route"],
    ["navigate", "https://example.test/7#route"],
    ["closed"],
  ]);
});

test("ends capture if Chrome replaces the source tab", async () => {
  const source = setup(async () => ({ url: "https://example.test/" }));
  assert.equal(await source.ready, true);
  source.onReplaced.emit(9, 8);
  source.onReplaced.emit(10, 7);
  source.onUpdated.emit(7, { url: "too late" });
  assert.deepEqual(source.events, [
    ["url", "https://example.test/"],
    ["closed"],
  ]);
});

test("keeps newer URL events and handles a tab disappearing during startup", async () => {
  const { promise, resolve } = Promise.withResolvers();
  const source = setup(() => promise);
  source.onUpdated.emit(7, { url: "new" });
  resolve({ url: "old" });
  assert.equal(await source.ready, true);
  assert.deepEqual(source.events, [["url", "new"]]);
  source.stop();

  const gone = setup(async () => {
    throw new Error("No tab with id: 7");
  });
  assert.equal(await gone.ready, false);
  assert.deepEqual(gone.events, [["closed"]]);

  const late = Promise.withResolvers();
  const closing = setup(() => late.promise);
  closing.onRemoved.emit(7);
  late.resolve({ url: "old" });
  assert.equal(await closing.ready, false);
  assert.deepEqual(closing.events, [["closed"]]);
});
