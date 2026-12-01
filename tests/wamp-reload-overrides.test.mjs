import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeOverrideStatus,
  OverrideReadiness,
  readOverrideDocument,
  refreshOverrideDocument,
  ReloadOverrides,
} from "../src/capture/reload-overrides.js";

const source = {
  tabId: 4,
  pageUrl: "https://fixture.invalid/sport",
  frameUrl: "https://frame.fixture.invalid/sport",
  frameId: 8,
  documentId: "original",
};
const sameFrame = { ...source, documentId: "frame-reload" };
const nextFrame = { ...sameFrame, frameId: 12 };

test("reads the inspected URL and frame from the extension-owned Chrome sender", () => {
  const sender = {
    id: "extension-id",
    tab: { id: source.tabId, url: source.pageUrl + "#tab" },
    url: source.frameUrl + "#anchor",
    frameId: source.frameId,
    documentId: source.documentId,
    documentLifecycle: "active",
  };
  assert.deepEqual(readOverrideDocument(sender, sender.id), source);
  assert.equal(
    readOverrideDocument({ ...sender, id: "other" }, sender.id),
    null,
  );
  assert.equal(
    readOverrideDocument({ ...sender, documentLifecycle: "cached" }, sender.id),
    null,
  );
});

test("takes the current SPA routes from Chrome while keeping the source document", async (t) => {
  t.after(() => delete globalThis.chrome);
  const pageUrl = `${source.pageUrl}/football`;
  const frameUrl = `${source.frameUrl}/football`;
  const requests = [];
  let documentId = source.documentId;
  globalThis.chrome = {
    webNavigation: {
      async getFrame(details) {
        requests.push(details);
        return details.frameId === 0
          ? { url: `${pageUrl}#page`, documentLifecycle: "active" }
          : {
              url: `${frameUrl}#frame`,
              documentId,
              documentLifecycle: "active",
            };
      },
    },
  };
  assert.deepEqual(await refreshOverrideDocument(source), {
    ...source,
    pageUrl,
    frameUrl,
  });
  assert.deepEqual(requests, [
    {
      tabId: source.tabId,
      frameId: source.frameId,
      documentId: source.documentId,
    },
    { tabId: source.tabId, frameId: 0 },
  ]);
  documentId = "replacement";
  assert.equal(await refreshOverrideDocument(source), null);
});

function remember(overrides, options = {}, scope = source) {
  const attempt = overrides.begin(scope);
  const rule = {
    token: attempt.token,
    endpoint: "wss://socket.fixture.invalid/wamp",
    procedure: "fixture.initial",
    topic: "fixture.scores",
    resultBody: '[[],{"label":"override"}]',
    ...options,
  };
  attempt.finish(true, rule);
  return rule;
}

test("a top-frame replacement waits for Chrome to confirm a reload", () => {
  const top = {
    ...source,
    frameId: 0,
    frameUrl: source.pageUrl,
  };
  const replacement = { ...top, documentId: "new-top-document" };
  for (const transition of ["link", "reload"]) {
    const overrides = new ReloadOverrides();
    const rule = remember(overrides, {}, top);
    assert.deepEqual(overrides.lookup(replacement), { rules: [], retry: true });
    overrides.navigate(top.tabId, top.pageUrl, transition);
    assert.deepEqual(overrides.lookup(replacement), {
      rules: transition === "reload" ? [rule] : [],
      retry: false,
    });
  }
});

test("shows a saved override separately from frame and WebSocket readiness", () => {
  const overrides = new ReloadOverrides();
  const rule = remember(overrides, {
    endpoint: "wss://frame.fixture.invalid/wamp",
  });
  const pending = overrides.inspect(source.tabId);
  const ready = { documentId: source.documentId, token: rule.token };
  const socket = {
    documentId: source.documentId,
    frameId: source.frameId,
    protocol: "wamp.2.json",
    state: "OPEN",
    url: "/wamp",
  };
  assert.equal(
    describeOverrideStatus(pending, undefined, [socket]).state,
    "saved",
  );
  assert.equal(
    describeOverrideStatus(pending, { ...ready, token: "other" }, [socket])
      .state,
    "saved",
  );
  for (const unrelated of [
    { ...socket, protocol: "wamp.2.msgpack" },
    { ...socket, documentId: "other-document" },
    { ...socket, state: "CLOSED" },
  ]) {
    assert.equal(
      describeOverrideStatus(pending, ready, [unrelated]).state,
      "waiting-socket",
    );
  }
  assert.deepEqual(
    describeOverrideStatus(pending, ready, [{ ...socket, url: "/other" }]),
    {
      state: "waiting-call",
      endpoint: rule.endpoint,
      procedure: rule.procedure,
      topic: rule.topic,
    },
  );
  assert.equal(describeOverrideStatus(null, ready, [socket]), null);
});

test("a closed socket clears readiness without discarding the saved override", () => {
  const overrides = new ReloadOverrides();
  const rule = remember(overrides);
  const pending = overrides.inspect(source.tabId);
  const readiness = new OverrideReadiness();
  const sibling = { ...source, frameId: source.frameId + 1 };
  assert.equal(readiness.record(pending, sibling, rule.token, true), false);
  assert.equal(readiness.record(pending, source, rule.token, true), true);
  assert.equal(readiness.record(pending, source, rule.token, false), true);
  assert.equal(readiness.record(pending, source, rule.token, true), false);
  assert.equal(readiness.describe(source.tabId, pending, []).state, "saved");
  assert.deepEqual(overrides.inspect(source.tabId).rule, rule);
});

test("only a replacement document in the same inspected page and frame gets the pending override", () => {
  const overrides = new ReloadOverrides();
  const rule = remember(overrides);
  assert.equal(overrides.resume(source), null);
  assert.equal(overrides.resume(nextFrame), null);
  overrides.navigate(source.tabId, source.pageUrl, "reload");
  assert.equal(overrides.resume({ ...nextFrame, tabId: 5 }), null);
  assert.equal(
    overrides.resume({ ...nextFrame, frameUrl: source.pageUrl }),
    null,
  );
  assert.deepEqual(overrides.resume(nextFrame), rule);
  assert.equal(overrides.resume(nextFrame), null);
  assert.equal(overrides.consume(source, rule.token), false);
  assert.equal(overrides.consume(nextFrame, rule.token), true);
  overrides.navigate(source.tabId, source.pageUrl, "reload");
  assert.equal(overrides.resume({ ...nextFrame, documentId: "next" }), null);
});

test("an early matching iframe lookup waits for the top reload before claiming", () => {
  const overrides = new ReloadOverrides();
  const rule = remember(overrides);
  assert.deepEqual(overrides.lookup(nextFrame), { rules: [], retry: true });
  assert.deepEqual(overrides.lookup(nextFrame), { rules: [], retry: true });
  assert.deepEqual(overrides.inspect(source.tabId), {
    owner: source,
    rule,
    navigation: 0,
  });

  overrides.navigate(source.tabId, source.pageUrl, "reload");
  assert.deepEqual(overrides.lookup(nextFrame), {
    rules: [rule],
    retry: false,
  });
  assert.deepEqual(overrides.inspect(source.tabId), {
    owner: nextFrame,
    rule,
    navigation: 1,
  });
  assert.deepEqual(overrides.lookup(nextFrame), { rules: [], retry: false });
});

test("restores an enabled override after an iframe changes position on page reload", () => {
  const overrides = new ReloadOverrides();
  const rule = remember(
    overrides,
    { persistent: { enabled: true, revision: 0 } },
    { ...source, frameSlot: "1/0" },
  );
  const replacement = { ...nextFrame, frameSlot: "0/0" };
  overrides.navigate(source.tabId, source.pageUrl, "reload");
  assert.deepEqual(overrides.lookup(replacement), {
    rules: [rule],
    retry: false,
  });
  assert.equal(
    overrides.inspect(source.tabId).owner.documentId,
    replacement.documentId,
  );
});

test("a confirmed page reload restores an override after the same iframe route changes its query", () => {
  const overrides = new ReloadOverrides();
  const owner = { ...source, frameUrl: `${source.frameUrl}?instance=1` };
  const replacement = {
    ...nextFrame,
    frameUrl: `${source.frameUrl}?instance=2`,
  };
  const rule = remember(overrides, {}, owner);
  assert.deepEqual(overrides.lookup(replacement), { rules: [], retry: true });
  assert.deepEqual(
    overrides.lookup({ ...replacement, frameId: owner.frameId }),
    {
      rules: [],
      retry: true,
    },
  );
  overrides.navigate(owner.tabId, owner.pageUrl, "reload");
  const miss = { rules: [], retry: false };
  for (const scope of [
    {
      ...replacement,
      frameUrl: "https://other.fixture.invalid/sport?instance=2",
    },
    {
      ...replacement,
      frameUrl: "https://frame.fixture.invalid/other?instance=2",
    },
  ]) {
    assert.deepEqual(overrides.lookup(scope), miss);
  }
  assert.deepEqual(overrides.lookup(replacement), {
    rules: [rule],
    retry: false,
  });
  assert.equal(overrides.consume(owner, rule.token), false);
  assert.equal(overrides.consume(replacement, rule.token), true);
});

test("an early iframe lookup does not retry for another document scope", () => {
  const overrides = new ReloadOverrides();
  remember(overrides);
  const miss = { rules: [], retry: false };
  for (const scope of [
    source,
    { ...nextFrame, documentId: source.documentId },
    { ...nextFrame, frameId: 0 },
    { ...nextFrame, tabId: source.tabId + 1 },
    { ...nextFrame, pageUrl: source.frameUrl },
    { ...nextFrame, frameUrl: source.pageUrl },
  ]) {
    assert.deepEqual(overrides.lookup(scope), miss);
  }
  assert.equal(overrides.inspect(source.tabId + 1), null);
});

test("reloading a frame with its same frame ID carries pending rules without top navigation", () => {
  const overrides = new ReloadOverrides();
  assert.deepEqual(overrides.resume(sameFrame), null);
  const rule = remember(overrides);
  assert.deepEqual(overrides.resume(sameFrame), rule);
  overrides.navigate(source.tabId, "https://fixture.invalid/other", "link");
  assert.equal(overrides.resume(nextFrame), null);
});

test("keeps overrides owned by sibling iframes with the same path separate", () => {
  const overrides = new ReloadOverrides();
  const persistent = { enabled: true, revision: 0 };
  const firstFrame = { ...source, frameUrl: `${source.frameUrl}?instance=1` };
  const siblingFrame = {
    ...source,
    frameId: 9,
    documentId: "sibling",
    frameUrl: `${source.frameUrl}?instance=2`,
  };
  const first = remember(overrides, { persistent }, firstFrame);
  const sibling = remember(
    overrides,
    { topic: "fixture.sibling", persistent },
    siblingFrame,
  );
  assert.deepEqual(
    overrides.lookup({ ...firstFrame, documentId: "first-reloaded" }),
    { rules: [first], retry: false },
  );
  assert.equal(
    overrides.inspect(source.tabId, sibling.token).owner.documentId,
    siblingFrame.documentId,
  );

  overrides.navigate(source.tabId, source.pageUrl, "reload");
  const replacement = {
    ...siblingFrame,
    frameId: 21,
    documentId: "sibling-reloaded",
  };
  assert.deepEqual(overrides.lookup(replacement), {
    rules: [sibling],
    retry: false,
  });
  assert.deepEqual(overrides.lookup(replacement), { rules: [], retry: false });
});

test("enabling a persistent rule replaces a queued Apply once for the same call", () => {
  const overrides = new ReloadOverrides();
  const once = remember(overrides);
  const persistent = remember(overrides, {
    persistent: { enabled: true, revision: 0 },
  });
  assert.equal(overrides.inspect(source.tabId, once.token), null);
  assert.deepEqual(
    overrides.inspect(source.tabId, persistent.token).rule,
    persistent,
  );
});

test("a same-URL navigation without a reload does not transfer an armed override", () => {
  const overrides = new ReloadOverrides();
  remember(overrides);
  overrides.navigate(source.tabId, source.pageUrl, "link");
  assert.equal(overrides.resume(nextFrame), null);
});

test("an armed override is consumed if its document changes route before the matching result", () => {
  const overrides = new ReloadOverrides();
  const rule = remember(overrides);
  const routed = { ...source, pageUrl: `${source.pageUrl}/football` };
  assert.equal(
    overrides.consume({ ...routed, documentId: "other" }, rule.token),
    false,
  );
  assert.equal(overrides.consume(routed, rule.token), true);
  assert.equal(overrides.inspect(routed.tabId), null);
});

test("an accepted replacement supersedes older arms, even if it is already consumed", () => {
  const overrides = new ReloadOverrides();
  const older = overrides.begin(source);
  const newer = overrides.begin(source);
  assert.equal(overrides.consume(source, newer.token), true);
  newer.finish(true, {
    token: newer.token,
    endpoint: "ws://fixture.invalid/wamp",
    procedure: "new",
    topic: null,
    resultBody: "[]",
  });
  older.finish(true, {
    token: older.token,
    endpoint: "ws://fixture.invalid/wamp",
    procedure: "old",
    topic: null,
    resultBody: "[]",
  });
  assert.equal(overrides.resume(sameFrame), null);
});

test("clearing the capture drops a pending rule and an in-flight acknowledgement", () => {
  const overrides = new ReloadOverrides();
  const rule = remember(overrides);
  const attempt = overrides.begin(source);
  overrides.clear(source.tabId);
  attempt.finish(true, { ...rule, token: attempt.token });
  assert.equal(overrides.resume(sameFrame), null);
});
