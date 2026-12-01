import { expect, test, type FrameLocator } from "@playwright/test";
import {
  captureDevTools,
  withInspector,
  type InspectPanel,
} from "./fixtures/wamp-inspector.js";

const selectedProcedure = "demo.success";
const selectedTopic = "score.live";
const editedBody = [["edited-fixture-result"], { wire: "override-only" }];
const hello = [1, "fixture", { roles: { caller: {} } }];

function wireResult(id: number) {
  return [50, id, { sequence: id }, [`server-${id}`], { wire: id }];
}

function wireCall(
  id: number,
  topic = selectedTopic,
  procedure = selectedProcedure,
  mode = "result",
) {
  return [48, id, {}, procedure, [], { topic, mode }];
}

async function sendCall(
  app: FrameLocator,
  id: number,
  topic = selectedTopic,
  procedure = selectedProcedure,
  mode = "result",
) {
  await app.getByRole("textbox", { name: "Procedure" }).fill(procedure);
  await app.getByRole("textbox", { name: "Topic" }).fill(topic);
  await app.getByRole("combobox", { name: "Server reply" }).selectOption(mode);
  await app.getByRole("button", { name: "Send CALL" }).click();
  await expect(app.getByRole("status", { name: "CALL state" })).toHaveText(
    mode === "hold" ? `Waiting #${id}` : `Received #${id}`,
  );
}

function findCallRow(id: number) {
  return `[...document.querySelectorAll('[aria-controls="message-inspector"][aria-expanded]')].find(
    (button) => button.querySelector('.message-type')?.textContent === 'CALL' &&
      button.querySelector('.request-id')?.textContent === ${JSON.stringify(`#${id}`)})`;
}

async function openCallReply(
  inspect: InspectPanel,
  id: number,
  topic = selectedTopic,
) {
  const row = findCallRow(id);
  await expect
    .poll(() =>
      inspect(`(() => {
        const call = ${row};
        return call?.querySelector('.latency')?.title === 'RESULT'
          ? call.querySelector('.row-topic')?.textContent : null;
      })()`),
    )
    .toBe(topic);
  await inspect(
    `(() => {
      const call = ${row};
      if (call.getAttribute('aria-expanded') !== 'true') call.click();
    })()`,
    true,
  );
}

async function openOverrideEditor(
  inspect: InspectPanel,
  expectedBody: unknown[] = wireResult(1).slice(3),
  id = 1,
  topic = selectedTopic,
) {
  await openCallReply(inspect, id, topic);
  await expect
    .poll(() =>
      inspect<string>(`(() => {
        const button = document.querySelector('#response-override-open');
        return button?.checkVisibility() && !button.disabled ? button.textContent.trim() : '';
      })()`),
    )
    .toBe("Override response");
  await inspect(
    "document.querySelector('#response-override-open').click()",
    true,
  );
  await expect
    .poll(() =>
      inspect<unknown[]>(`(() => {
        const editor = document.querySelector('#response-override-body');
        return editor?.closest('#message-inspector') && editor.checkVisibility()
          ? JSON.parse(editor.value) : null;
      })()`),
    )
    .toEqual(expectedBody);
  await expectPreview(inspect, false);
}

async function expectPreview(inspect: InspectPanel, visible: boolean) {
  await expect
    .poll(() =>
      inspect("document.querySelector('#payload-contents')?.checkVisibility()"),
    )
    .toBe(visible);
}

function findPayloadText(inspect: InspectPanel, text: string) {
  return inspect(`(() => {
    if (document.querySelector('#payload-search').hidden)
      document.querySelector('#toggle-payload-search').click();
    const query = document.querySelector('#payload-query');
    query.focus();
    query.value = ${JSON.stringify(text)};
    query.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
}

async function expectDraftMatch(
  inspect: InspectPanel,
  count: string,
  selected: string,
) {
  await expect
    .poll(() =>
      inspect(`(() => {
        const editor = document.querySelector('#response-override-body');
        return {
          count: document.querySelector('#payload-match-count')?.textContent,
          selected: editor.value.slice(editor.selectionStart, editor.selectionEnd),
        };
      })()`),
    )
    .toEqual({ count, selected });
}

function fillOverrideEditor(inspect: InspectPanel, text: string) {
  return inspect(`(() => {
    const body = document.querySelector('#response-override-body');
    body.focus();
    body.value = ${JSON.stringify(text)};
    body.setSelectionRange(body.value.length, body.value.length);
    body.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
}

async function applyOverride(inspect: InspectPanel) {
  await inspect(
    "document.querySelector('#response-override-apply').click()",
    true,
  );
  await expectPreview(inspect, true);
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('#response-override-status')?.textContent",
      ),
    )
    .toContain("The next matching CALL");
}

async function expectOverrideBadge(
  inspect: InspectPanel,
  id: number,
  label: "" | "Override pending" | "Overridden",
  replyType = "RESULT",
) {
  await expect
    .poll(() =>
      inspect(`(() => {
        const call = ${findCallRow(id)};
        if (call?.querySelector('.latency')?.title !== ${JSON.stringify(replyType)}) return null;
        const badge = call.querySelector('.override-badge');
        return badge?.checkVisibility() ? badge.textContent.trim() : '';
      })()`),
    )
    .toBe(label);
}

function readPreviewTree(inspect: InspectPanel, selector: string) {
  return inspect<unknown[] | null>(`(() => {
    const tree = document.querySelector(${JSON.stringify(selector)})?.querySelector('.json-tree');
    if (!tree) return null;
    for (const branch of tree.querySelectorAll('.json-branch[aria-expanded="false"]'))
      branch.click();
    return JSON.parse(tree.textContent);
  })()`);
}

function readOpenReply(inspect: InspectPanel) {
  return readPreviewTree(
    inspect,
    '#payload-contents > [data-payload="response"]',
  );
}

async function expectSavedOverride(inspect: InspectPanel) {
  await expect
    .poll(() =>
      inspect(`(() => {
        const section = document.querySelector('#saved-override-payload');
        return section?.checkVisibility()
          ? section.querySelector('header')?.textContent ?? ''
          : '';
      })()`),
    )
    .toContain("Override payload");
  await expect
    .poll(() => readPreviewTree(inspect, "#saved-override-payload"))
    .toEqual(editedBody);
  await expect.poll(() => readOpenReply(inspect)).toEqual(wireResult(1));
}

async function openOverrideList(inspect: InspectPanel) {
  await expect
    .poll(() =>
      inspect(
        "document.querySelector('#persistent-overrides-summary')?.checkVisibility()",
      ),
    )
    .toBe(true);
  await inspect(
    `(() => {
    const details = document.querySelector('#persistent-overrides');
    if (!details.open) details.querySelector('summary').click();
  })()`,
    true,
  );
}

function overrideRow(topic: string) {
  return `[...document.querySelectorAll('#persistent-override-list > li')].find(
    (item) => item.querySelector('.persistent-override-target').textContent.endsWith(${JSON.stringify(` · ${topic}`)}))`;
}

async function expectToggle(
  inspect: InspectPanel,
  topic: string,
  enabled: boolean,
) {
  await openOverrideList(inspect);
  await expect
    .poll(() =>
      inspect(`(() => {
      const item = ${overrideRow(topic)};
      const button = item?.querySelector('.persistent-override-toggle');
      return button?.checkVisibility() && button.getAttribute('aria-disabled') !== 'true'
        ? { label: button.textContent.trim(), enabled: item.hasAttribute('data-enabled') }
        : null;
    })()`),
    )
    .toEqual({
      label: enabled ? "Disable override" : "Enable override",
      enabled,
    });
}

function toggleOverride(inspect: InspectPanel, topic: string) {
  return inspect(
    `(${overrideRow(topic)}).querySelector('.persistent-override-toggle').click()`,
    true,
  );
}

test("finds, formats, and undoes edits in override JSON with keyboard shortcuts", async () => {
  test.setTimeout(45_000);
  await withInspector(async ({ app, inspect, frontend }) => {
    await sendCall(app, 1);
    await openOverrideEditor(inspect);

    const editor = "#response-override-body";
    const find = "#payload-query";
    const query = "edited-fixture-result";
    const read = () =>
      inspect<string[]>(
        `[${JSON.stringify(editor)}, ${JSON.stringify(find)}].map(selector => document.querySelector(selector).value)`,
      );
    const matchCount = () =>
      inspect("document.querySelector('#payload-match-count').textContent");
    const activeField = () => inspect("document.activeElement.id");
    const highlightedMatch = () =>
      inspect(`(() => {
        const editor = document.querySelector('${editor}');
        const style = getComputedStyle(editor);
        const [left, top] = style.backgroundPosition.split(' ').map(parseFloat);
        const [width, height] = style.backgroundSize.split(' ').map(parseFloat);
        return {
          offset: editor.selectionStart,
          text: editor.value.slice(editor.selectionStart, editor.selectionEnd),
          highlighted: style.backgroundImage !== 'none' && width > 0 && height > 0 &&
            left >= editor.scrollLeft && left + width <= editor.scrollLeft + editor.clientWidth &&
            top >= editor.scrollTop && top + height <= editor.scrollTop + editor.clientHeight,
        };
      })()`);
    const [original] = (await read())!;
    const edited = JSON.stringify(editedBody);
    const formatted = JSON.stringify(editedBody, null, 2);
    const replaceText = async (selector: string, text: string) => {
      await inspect(`(() => {
        const field = document.querySelector(${JSON.stringify(selector)});
        field.focus();
        field.select();
      })()`);
      await frontend.command("Input.insertText", { text });
    };
    const alt = 1;
    const ctrl = 2;
    const meta = 4;
    const shift = 8;
    const press = async (letter: string, modifiers: number, key?: string) => {
      const isEnter = letter === "Enter";
      const upper = letter.toUpperCase();
      const params = {
        code: isEnter ? "Enter" : `Key${upper}`,
        key: key ?? (isEnter || !(modifiers & shift) ? letter : upper),
        modifiers,
        windowsVirtualKeyCode: isEnter ? 13 : upper.charCodeAt(0),
      };
      await frontend.command("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        ...params,
      });
      await frontend.command("Input.dispatchKeyEvent", {
        type: "keyUp",
        ...params,
      });
    };

    await replaceText(editor, edited);
    await press("f", meta);
    await expect.poll(activeField).toBe("payload-query");
    await findPayloadText(inspect, "-");
    await expect.poll(matchCount).toBe("1 / 3");
    await expect.poll(activeField).toBe("payload-query");
    await press("Enter", 0);
    await expect.poll(matchCount).toBe("2 / 3");
    await expect.poll(activeField).toBe("payload-query");
    const firstDash = edited.indexOf("-");
    const secondDash = edited.indexOf("-", firstDash + 1);
    await expect
      .poll(highlightedMatch)
      .toEqual({ offset: secondDash, text: "-", highlighted: true });
    await captureDevTools(frontend, "wamp-override-enter-highlight.png");
    await press("Enter", shift);
    await expect.poll(matchCount).toBe("1 / 3");
    await expect
      .poll(highlightedMatch)
      .toEqual({ offset: firstDash, text: "-", highlighted: true });
    await expect.poll(read).toEqual([edited, "-"]);
    await replaceText(find, query);
    await expect.poll(matchCount).toBe("1 / 1");
    await inspect(`document.querySelector('${editor}').focus()`);
    await press("f", ctrl);
    await expect.poll(activeField).toBe("payload-query");
    await expect.poll(read).toEqual([edited, query]);
    await inspect(`document.querySelector('${editor}').focus()`);
    await press("f", alt | shift, "Ï");
    await expect.poll(read).toEqual([formatted, query]);
    await expect.poll(matchCount).toBe("1 / 1");
    await press("f", alt | shift, "Ï");
    await press("z", meta);
    await expect.poll(read).toEqual([edited, query]);
    await press("z", meta | shift);
    await expect.poll(read).toEqual([formatted, query]);
    await press("z", meta);
    await press("z", meta | alt);
    await expect.poll(read).toEqual([edited, query]);
    await press("z", meta);
    await expect.poll(read).toEqual([original, query]);
    await expect.poll(matchCount).toBe("No matches");
    await press("z", meta | shift);
    await expect.poll(read).toEqual([edited, query]);
    await expect.poll(matchCount).toBe("1 / 1");

    await press("z", meta);
    await inspect(
      "document.querySelector('#response-override-cancel').click()",
    );
    await openOverrideEditor(inspect);
    await press("z", meta | shift);
    await expect.poll(read).toEqual([original, query]);

    await replaceText(editor, edited);
    await press("z", ctrl);
    await expect.poll(read).toEqual([original, query]);
    await press("z", ctrl | shift);
    await expect.poll(read).toEqual([edited, query]);
    await press("z", ctrl);
    await replaceText(editor, "[[");
    await press("f", alt | shift);
    await expect.poll(read).toEqual(["[[", query]);
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#response-override-error').textContent",
        ),
      )
      .toBe("Enter valid JSON.");
    await press("z", ctrl);
    await expect.poll(read).toEqual([original, query]);
    const replacement = [["new-draft"], { wire: "keyboard" }];
    const replacementText = JSON.stringify(replacement);
    await replaceText(editor, replacementText);
    await press("y", ctrl);
    await expect.poll(read).toEqual([replacementText, query]);
    await press("z", ctrl);
    await expect.poll(read).toEqual([original, query]);
    await press("y", ctrl);
    await expect.poll(read).toEqual([replacementText, query]);

    await applyOverride(inspect);
    await sendCall(app, 2);
    await expect(app.getByRole("log", { name: "Reply frame" })).toHaveText(
      JSON.stringify([...wireResult(2).slice(0, 3), ...replacement]),
    );
  });
});

test("finds, saves, and reuses an edited one-shot override in JSON preview", async () => {
  test.setTimeout(45_000);
  await withInspector(async ({ fixture, page, app, inspect, frontend }) => {
    const reply = app.getByRole("log", { name: "Reply frame" });
    await sendCall(app, 1);
    await expect(reply).toHaveText(JSON.stringify(wireResult(1)));
    await expectOverrideBadge(inspect, 1, "");
    await openCallReply(inspect, 1);
    await findPayloadText(inspect, "SERVER-1");
    await expect
      .poll(() =>
        inspect("document.querySelector('#payload-match-count')?.textContent"),
      )
      .toBe("1 / 1");
    await openOverrideEditor(inspect);
    await expectDraftMatch(inspect, "1 / 1", "server-1");
    await fillOverrideEditor(
      inspect,
      JSON.stringify([["server-1", "server-10"], { wire: 1 }], null, 2),
    );
    await expectDraftMatch(inspect, "1 / 2", "");
    await inspect(
      "document.querySelector('#next-payload-match').click()",
      true,
    );
    await expectDraftMatch(inspect, "2 / 2", "server-1");
    await expect
      .poll(() =>
        inspect(`(() => {
          const editor = document.querySelector('#response-override-body');
          return editor.value.slice(editor.selectionStart, editor.selectionEnd + 1);
        })()`),
      )
      .toBe("server-10");
    await inspect(`(() => {
      const query = document.querySelector('#payload-query');
      query.focus();
      query.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', bubbles: true, cancelable: true,
      }));
    })()`);
    await expectDraftMatch(inspect, "1 / 2", "server-1");
    await page.bringToFront();
    await captureDevTools(frontend, "wamp-override-editor.png");
    await inspect(
      "document.querySelector('#response-override-cancel').click()",
      true,
    );
    await expectPreview(inspect, true);
    await expectOverrideBadge(inspect, 1, "");
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#response-override-status')?.textContent",
        ),
      )
      .not.toContain("The next matching CALL");
    await openOverrideEditor(inspect);
    await applyOverride(inspect);
    await expectOverrideBadge(inspect, 1, "Override pending");
    const typeWidth = "--message-column-type";
    await inspect(
      `document.querySelector('.stream').style.setProperty('${typeWidth}', '64px')`,
    );
    await expect
      .poll(() =>
        inspect(`(() => {
          const type = (${findCallRow(1)}).querySelector('.message-kind');
          const badge = type.querySelector('.override-badge');
          return badge.getBoundingClientRect().right - type.getBoundingClientRect().right;
        })()`),
      )
      .toBeLessThanOrEqual(0);
    await captureDevTools(frontend, "wamp-override-narrow-type.png");
    await inspect(
      `document.querySelector('.stream').style.removeProperty('${typeWidth}')`,
    );

    await sendCall(app, 2, selectedTopic, selectedProcedure, "error");
    await expect(reply).toHaveText(
      JSON.stringify([8, 48, 2, {}, "fixture.failed"]),
    );
    await expectOverrideBadge(inspect, 1, "");
    await expectOverrideBadge(inspect, 2, "", "ERROR");
    await sendCall(app, 3);
    await expect(reply).toHaveText(JSON.stringify(wireResult(3)));
    await openOverrideEditor(inspect);
    await fillOverrideEditor(inspect, "{");
    await inspect(
      "document.querySelector('#response-override-apply').click()",
      true,
    );
    await expect
      .poll(() =>
        inspect<string>(`(() => {
          const error = document.querySelector('#response-override-error');
          return error?.checkVisibility() ? error.textContent.trim() : '';
        })()`),
      )
      .toBeTruthy();
    await fillOverrideEditor(inspect, JSON.stringify(editedBody));
    await applyOverride(inspect);
    await expectOverrideBadge(inspect, 1, "Override pending");
    await expectSavedOverride(inspect);
    await findPayloadText(inspect, "override-only");
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#saved-override-payload mark')?.textContent",
        ),
      )
      .toBe("override-only");
    expect(fixture.calls).toHaveLength(4);
    await inspect("document.querySelector('#expand-inspector').click()", true);
    await inspect("document.querySelector('#payload-contents').scrollTop = 0");
    await page.bringToFront();
    await captureDevTools(frontend, "wamp-override-saved.png");
    await inspect("document.querySelector('#expand-inspector').click()", true);

    await inspect("document.querySelector('#close-inspector').click()", true);
    await expectPreview(inspect, false);
    await openOverrideEditor(inspect, editedBody);
    await fillOverrideEditor(inspect, JSON.stringify([["discarded draft"]]));
    await inspect(
      "document.querySelector('#response-override-cancel').click()",
      true,
    );
    await expectSavedOverride(inspect);

    await sendCall(app, 4, "score.pre_match");
    await expect(reply).toHaveText(JSON.stringify(wireResult(4)));
    await expectOverrideBadge(inspect, 4, "");
    await sendCall(app, 5, selectedTopic, "demo.other");
    await expect(reply).toHaveText(JSON.stringify(wireResult(5)));
    await expectOverrideBadge(inspect, 5, "");
    await expectOverrideBadge(inspect, 1, "Override pending");

    await sendCall(app, 6, selectedTopic, selectedProcedure, "hold");
    await expect.poll(() => fixture?.calls.length).toBe(7);
    await expect(reply).toBeEmpty();
    await expectOverrideBadge(inspect, 1, "Override pending");
    expect(fixture.replies).toHaveLength(6);
    fixture.release(6);

    const replay = [50, 6, { sequence: 6 }, ...editedBody];
    await expect(reply).toHaveText(JSON.stringify(replay));
    await expect(reply).toHaveAttribute("data-trusted", "true");
    expect(fixture.replies.at(-1)).toEqual(wireResult(6));
    await expectOverrideBadge(inspect, 1, "");
    await expectOverrideBadge(inspect, 6, "Overridden");
    await openCallReply(inspect, 6);
    await expect
      .poll(() =>
        inspect("document.querySelector('#payload-contents')?.textContent"),
      )
      .toContain("Overridden");
    await expect.poll(() => readOpenReply(inspect)).toEqual(replay);
    await page.bringToFront();
    await captureDevTools(frontend, "wamp-override-response.png");

    await sendCall(app, 7);
    await expect(reply).toHaveText(JSON.stringify(wireResult(7)));
    await expectOverrideBadge(inspect, 7, "");

    await openCallReply(inspect, 1);
    await expectSavedOverride(inspect);
    await openOverrideEditor(inspect, editedBody);
    await applyOverride(inspect);
    await expectOverrideBadge(inspect, 1, "Override pending");
    await sendCall(app, 8);
    await expect(reply).toHaveText(
      JSON.stringify([50, 8, { sequence: 8 }, ...editedBody]),
    );
    expect(fixture.replies.at(-1)).toEqual(wireResult(8));
    await expectOverrideBadge(inspect, 8, "Overridden");
    await expectOverrideBadge(inspect, 1, "");

    const matching = {
      procedure: selectedProcedure,
      topic: selectedTopic,
      mode: "result",
    };
    const outgoing = [
      matching,
      { ...matching, mode: "error" },
      matching,
      { ...matching, topic: "score.pre_match" },
      { ...matching, procedure: "demo.other" },
      { ...matching, mode: "hold" },
      matching,
      matching,
    ];
    expect(fixture.calls).toEqual([
      [1, "fixture", { roles: { caller: {} } }],
      ...outgoing.map(({ procedure, topic, mode }, index) => [
        48,
        index + 1,
        {},
        procedure,
        [],
        { topic, mode },
      ]),
    ]);
  });
});

for (const restart of [false, true]) {
  test(
    restart
      ? "uses an armed override once after the extension service worker restarts"
      : "uses an armed override once after Football changes both document URLs",
    async () => {
      test.setTimeout(45_000);
      const startupCallId = 101;
      await withInspector(
        async ({ fixture, page, app, inspect, frontend, restartWorker }) => {
          const reply = app.getByRole("log", { name: "Reply frame" });
          if (!restart) {
            await page.getByRole("button", { name: "Football" }).click();
            await expect(page).toHaveURL(/\/sport\/football$/);
            expect(fixture.connectionCount).toBe(1);
          }
          await sendCall(app, 1);
          await expect(reply).toHaveText(JSON.stringify(wireResult(1)));

          await openOverrideEditor(inspect);
          await fillOverrideEditor(inspect, JSON.stringify(editedBody));
          await applyOverride(inspect);
          await expectOverrideBadge(inspect, 1, "Override pending");
          expect(fixture.connectionCount).toBe(1);
          expect(fixture.calls).toHaveLength(2);

          if (restart) await restartWorker();
          await page.reload({ waitUntil: "domcontentloaded" });
          if (!restart)
            await expect(page.getByTitle("WAMP app")).toHaveAttribute(
              "src",
              "/app/football?instance=2",
            );
          const replay = [
            50,
            startupCallId,
            { sequence: startupCallId },
            ...editedBody,
          ];
          await expect(reply).toHaveText(JSON.stringify(replay));
          await expect(reply).toHaveAttribute("data-trusted", "true");
          expect(fixture.connectionCount).toBe(2);
          expect(fixture.replies.at(-1)).toEqual(wireResult(startupCallId));
          await expectOverrideBadge(inspect, startupCallId, "Overridden");
          await openCallReply(inspect, startupCallId);
          await expect.poll(() => readOpenReply(inspect)).toEqual(replay);
          await page.bringToFront();
          await captureDevTools(
            frontend,
            restart
              ? "wamp-override-worker-restart.png"
              : "wamp-override-reload.png",
          );

          if (restart) await restartWorker();
          await page.reload({ waitUntil: "domcontentloaded" });
          await expect(reply).toHaveText(
            JSON.stringify(wireResult(startupCallId)),
          );
          await expectOverrideBadge(inspect, startupCallId, "");
          expect(fixture.connectionCount).toBe(3);

          expect(fixture.calls).toEqual([
            hello,
            wireCall(1),
            hello,
            wireCall(startupCallId),
            hello,
            wireCall(startupCallId),
          ]);
          expect(fixture.replies.filter(([type]) => type === 50)).toEqual([
            wireResult(1),
            wireResult(startupCallId),
            wireResult(startupCallId),
          ]);
        },
        { startupCallId, rotatingFrameQuery: !restart },
      );
    },
  );
}

test("shows a ready override after reload until a matching topic arrives", async () => {
  test.setTimeout(45_000);
  const startupCallId = 101;
  const startupTopic = "score.pre_match";
  const matchingCallId = startupCallId + 1;
  await withInspector(
    async ({ fixture, page, app, inspect, frontend }) => {
      const reply = app.getByRole("log", { name: "Reply frame" });
      await sendCall(app, 1);
      await expect(reply).toHaveText(JSON.stringify(wireResult(1)));
      await openOverrideEditor(inspect);
      await fillOverrideEditor(inspect, JSON.stringify(editedBody));
      await applyOverride(inspect);
      await expectOverrideBadge(inspect, 1, "Override pending");

      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(reply).toHaveText(JSON.stringify(wireResult(startupCallId)));
      expect(fixture.connectionCount).toBe(2);
      await expectOverrideBadge(inspect, startupCallId, "");
      await expect
        .poll(() =>
          inspect(`(() => {
            const status = document.querySelector('#pending-override-status');
            return status?.checkVisibility() ? status.textContent : '';
          })()`),
        )
        .toEqual(
          expect.stringMatching(
            /Override ready · Waiting for matching CALL[\s\S]*demo\.success[\s\S]*score\.live/,
          ),
        );
      expect(fixture.calls).toHaveLength(4);
      await page.bringToFront();
      await captureDevTools(frontend, "wamp-override-pending.png");

      await sendCall(app, matchingCallId);
      const replay = [
        50,
        matchingCallId,
        { sequence: matchingCallId },
        ...editedBody,
      ];
      await expect(reply).toHaveText(JSON.stringify(replay));
      await expect(reply).toHaveAttribute("data-trusted", "true");
      await expectOverrideBadge(inspect, matchingCallId, "Overridden");
      await expectOverrideBadge(inspect, startupCallId, "");
      await expect
        .poll(() =>
          inspect(
            "Boolean(document.querySelector('#pending-override-status')?.checkVisibility())",
          ),
        )
        .toBe(false);
      await openCallReply(inspect, matchingCallId);
      await expect.poll(() => readOpenReply(inspect)).toEqual(replay);

      expect(fixture.calls).toEqual([
        hello,
        wireCall(1),
        hello,
        wireCall(startupCallId, startupTopic),
        wireCall(matchingCallId),
      ]);
      expect(fixture.replies.filter(([type]) => type === 50)).toEqual([
        wireResult(1),
        wireResult(startupCallId),
        wireResult(matchingCallId),
      ]);
    },
    { startupCallId, startupTopic, rotatingFrameQuery: true },
  );
});

test("keeps an enabled or disabled override across refreshes and reuses its saved JSON", async () => {
  test.setTimeout(45_000);
  const startupCallId = 101;
  const otherTopic = "score.pre_match";
  const otherProcedure = "demo.other";
  await withInspector(
    async ({ fixture, page, app, inspect, frontend, restartWorker }) => {
      const reply = app.getByRole("log", { name: "Reply frame" });

      async function expectReply(id: number, overridden: boolean) {
        const frame = overridden
          ? [50, id, { sequence: id }, ...editedBody]
          : wireResult(id);
        await expect(reply).toHaveText(JSON.stringify(frame));
        await expect(reply).toHaveAttribute("data-trusted", "true");
        await expectOverrideBadge(inspect, id, overridden ? "Overridden" : "");
        expect(fixture.replies.at(-1)).toEqual(wireResult(id));
      }

      async function reloadAndExpect(enabled: boolean, connections: number) {
        await page.reload({ waitUntil: "domcontentloaded" });
        await expectReply(startupCallId, enabled);
        await expectToggle(inspect, selectedTopic, enabled);
        expect(fixture.connectionCount).toBe(connections);
      }

      await page.getByRole("button", { name: "Football" }).click();
      await expect(page).toHaveURL(/\/sport\/football$/);
      await sendCall(app, 1);
      await expectReply(1, false);
      await openOverrideEditor(inspect);
      await applyOverride(inspect);
      await expectOverrideBadge(inspect, 1, "Override pending");
      await openOverrideEditor(inspect);
      await fillOverrideEditor(inspect, JSON.stringify(editedBody));
      await expect
        .poll(() =>
          inspect(`(() => {
            const button = document.querySelector('#response-override-enable');
            return button?.checkVisibility() && !button.disabled
              ? button.textContent.trim()
              : '';
          })()`),
        )
        .toBe("Enable override");
      await inspect(
        "document.querySelector('#response-override-enable').click()",
        true,
      );
      await expectPreview(inspect, true);
      await expectToggle(inspect, selectedTopic, true);
      await expectSavedOverride(inspect);

      await sendCall(app, 2);
      await expectReply(2, true);
      await sendCall(app, 3);
      await expectReply(3, true);
      await sendCall(app, 4, otherTopic);
      await expectReply(4, false);
      await sendCall(app, 5, selectedTopic, otherProcedure);
      await expectReply(5, false);

      await reloadAndExpect(true, 2);
      await page.getByRole("button", { name: "Sports", exact: true }).click();
      await expect(page).toHaveURL(`${fixture.origin}/`);
      await restartWorker();
      await reloadAndExpect(true, 3);
      await page.bringToFront();
      await captureDevTools(frontend, "wamp-override-enabled.png");

      const held = wireCall(102, selectedTopic, selectedProcedure, "hold");
      await sendCall(app, 102, selectedTopic, selectedProcedure, "hold");
      await expect.poll(() => fixture.calls.at(-1)).toEqual(held);
      await toggleOverride(inspect, selectedTopic);
      await expectToggle(inspect, selectedTopic, false);
      fixture.release(102);
      await expectReply(102, false);

      await reloadAndExpect(false, 4);
      await page.bringToFront();
      await captureDevTools(frontend, "wamp-override-disabled.png");
      await toggleOverride(inspect, selectedTopic);
      await expectToggle(inspect, selectedTopic, true);
      await sendCall(app, 102);
      await expectReply(102, true);

      expect(fixture.calls).toEqual([
        hello,
        wireCall(1),
        wireCall(2),
        wireCall(3),
        wireCall(4, otherTopic),
        wireCall(5, selectedTopic, otherProcedure),
        hello,
        wireCall(startupCallId),
        hello,
        wireCall(startupCallId),
        held,
        hello,
        wireCall(startupCallId),
        wireCall(102),
      ]);
    },
    { startupCallId, rotatingFrameQuery: true, prependFrameOnFirstLoad: true },
  );
});

test("finds a reply from main search and manages multiple overrides independently", async () => {
  test.setTimeout(45_000);
  await withInspector(async ({ fixture, page, app, inspect }) => {
    const archivedTopic = "score.archived";
    const archivedBody = [["archived override"], { wire: "archived" }];
    const reply = app.getByRole("log", { name: "Reply frame" });

    function search(text: string) {
      return inspect(`(() => {
        const input = document.querySelector('#message-search');
        input.value = ${JSON.stringify(text)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
    }

    async function enableOverride(id: number, topic: string, body: unknown[]) {
      await openOverrideEditor(inspect, wireResult(id).slice(3), id, topic);
      await fillOverrideEditor(inspect, JSON.stringify(body));
      await inspect(
        "document.querySelector('#response-override-enable').click()",
        true,
      );
      await expectPreview(inspect, true);
      await expectToggle(inspect, topic, true);
    }

    async function expectBody(id: number, body: unknown[]) {
      await expect(reply).toHaveText(
        JSON.stringify([50, id, { sequence: id }, ...body]),
      );
    }

    async function deleteOverride(topic: string) {
      const button = `(${overrideRow(topic)})?.querySelector('.persistent-override-delete')`;
      await expect
        .poll(() => inspect(`${button}?.checkVisibility() ?? false`))
        .toBe(true);
      await inspect(
        `(() => {
        const action = ${button};
        action.focus();
        action.click();
      })()`,
        true,
      );
      await expect
        .poll(() => inspect(`Boolean(${overrideRow(topic)})`))
        .toBe(false);
      await expect
        .poll(() => inspect("document.activeElement?.id"))
        .toMatch(/^(persistent-overrides-summary|message-search|show-search)$/);
    }

    await sendCall(app, 1);
    await sendCall(app, 2, archivedTopic);
    await expectOverrideBadge(inspect, 2, "");
    await search('"wire":2');
    await expect
      .poll(() =>
        inspect(`([...document.querySelectorAll('[aria-controls="message-inspector"][aria-expanded]')]
        .filter((button) => button.checkVisibility())
        .map((button) => button.querySelector('.request-id')?.textContent))`),
      )
      .toEqual(["#2"]);
    await enableOverride(2, archivedTopic, archivedBody);
    await search("");
    await enableOverride(1, selectedTopic, editedBody);
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#persistent-overrides-count').textContent",
        ),
      )
      .toBe("Response Overrides (2)");
    await expectToggle(inspect, archivedTopic, true);

    await sendCall(app, 3, archivedTopic);
    await expectBody(3, archivedBody);
    await sendCall(app, 4);
    await expectBody(4, editedBody);

    await toggleOverride(inspect, archivedTopic);
    await expectToggle(inspect, archivedTopic, false);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectToggle(inspect, archivedTopic, false);
    await expectToggle(inspect, selectedTopic, true);
    await sendCall(app, 1, archivedTopic);
    await expectBody(1, wireResult(1).slice(3));
    await sendCall(app, 2);
    await expectBody(2, editedBody);
    await toggleOverride(inspect, archivedTopic);
    await expectToggle(inspect, archivedTopic, true);
    await sendCall(app, 3, archivedTopic);
    await expectBody(3, archivedBody);

    await sendCall(app, 4, archivedTopic, selectedProcedure, "hold");
    await expect
      .poll(() => fixture.calls.at(-1))
      .toEqual(wireCall(4, archivedTopic, selectedProcedure, "hold"));
    await deleteOverride(archivedTopic);
    await expectToggle(inspect, selectedTopic, true);
    fixture.release(4);
    await expectBody(4, wireResult(4).slice(3));

    await page.reload({ waitUntil: "domcontentloaded" });
    await expectToggle(inspect, selectedTopic, true);
    await expect
      .poll(() => inspect(`Boolean(${overrideRow(archivedTopic)})`))
      .toBe(false);
    await sendCall(app, 1, archivedTopic);
    await expectBody(1, wireResult(1).slice(3));
    await sendCall(app, 2);
    await expectBody(2, editedBody);

    await toggleOverride(inspect, selectedTopic);
    await expectToggle(inspect, selectedTopic, false);
    await deleteOverride(selectedTopic);
    await expect
      .poll(() =>
        inspect("document.querySelector('#persistent-overrides').hidden"),
      )
      .toBe(true);
  });
});

test("edits and recreates a persistent override from the same overridden CALL", async () => {
  await withInspector(async ({ app, inspect }) => {
    const enabledEdit = [["updated while enabled"], { value: 2 }];
    const disabledEdit = [["updated while disabled"], { value: 3 }];
    const reply = app.getByRole("log", { name: "Reply frame" });
    const click = (selector: string) =>
      inspect(
        `document.querySelector(${JSON.stringify(selector)}).click()`,
        true,
      );

    async function editFromHistoricalCall(body: unknown[], label: string) {
      await openCallReply(inspect, 2);
      const opener = "document.querySelector('#response-override-open')";
      await expect
        .poll(() =>
          inspect(
            `${opener}.checkVisibility() && !${opener}.disabled && ${opener}.textContent.trim()`,
          ),
        )
        .toBe(label);
      await click("#response-override-open");
      await expect
        .poll(() =>
          inspect(
            "JSON.parse(document.querySelector('#response-override-body').value)",
          ),
        )
        .toEqual(body);
    }

    async function expectBody(id: number, body: unknown[]) {
      await expect(reply).toHaveText(
        JSON.stringify([50, id, { sequence: id }, ...body]),
      );
    }

    await sendCall(app, 1);
    await openOverrideEditor(inspect);
    await fillOverrideEditor(inspect, JSON.stringify(editedBody));
    await click("#response-override-enable");
    await expectToggle(inspect, selectedTopic, true);

    await sendCall(app, 2);
    await expectBody(2, editedBody);
    await expectOverrideBadge(inspect, 2, "Overridden");
    await editFromHistoricalCall(editedBody, "Edit override");
    await fillOverrideEditor(inspect, JSON.stringify(enabledEdit));
    await expect
      .poll(() =>
        inspect(
          "document.querySelector('#response-override-enable').textContent.trim()",
        ),
      )
      .toBe("Save changes");
    await click("#response-override-enable");
    await expectPreview(inspect, true);
    await sendCall(app, 3);
    await expectBody(3, enabledEdit);

    await toggleOverride(inspect, selectedTopic);
    await expectToggle(inspect, selectedTopic, false);
    await editFromHistoricalCall(enabledEdit, "Edit override");
    await fillOverrideEditor(inspect, JSON.stringify(disabledEdit));
    await click("#response-override-enable");
    await expectPreview(inspect, true);
    await expectToggle(inspect, selectedTopic, false);
    await sendCall(app, 4);
    await expectBody(4, wireResult(4).slice(3));

    await toggleOverride(inspect, selectedTopic);
    await expectToggle(inspect, selectedTopic, true);
    await sendCall(app, 5);
    await expectBody(5, disabledEdit);

    await inspect(
      `(${overrideRow(selectedTopic)}).querySelector('.persistent-override-delete').click()`,
      true,
    );
    await expect
      .poll(() => inspect(`Boolean(${overrideRow(selectedTopic)})`))
      .toBe(false);
    await expectOverrideBadge(inspect, 2, "Overridden");
    await expect
      .poll(() => readOpenReply(inspect))
      .toEqual([50, 2, { sequence: 2 }, ...editedBody]);
    await editFromHistoricalCall(wireResult(2).slice(3), "Override response");
    await click("#response-override-enable");
    await expectToggle(inspect, selectedTopic, true);
    await sendCall(app, 6);
    await expectBody(6, wireResult(2).slice(3));
  });
});
