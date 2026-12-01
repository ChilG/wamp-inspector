import assert from "node:assert/strict";
import { test } from "node:test";
import { bindOverrideEditorHistory } from "../src/devtools/panel-override-editor-history.js";

class Editor extends EventTarget {
  value = "[]";
  selectionStart = 1;
  selectionEnd = 1;
  selectionDirection = "none";
  readOnly = false;

  setSelectionRange(start, end, direction = "none") {
    this.selectionStart = start;
    this.selectionEnd = end;
    this.selectionDirection = direction;
  }

  change(value, cursor, inputType) {
    this.dispatchEvent(new Event("beforeinput"));
    this.value = value;
    this.setSelectionRange(cursor, cursor);
    this.dispatchEvent(Object.assign(new Event("input"), { inputType }));
  }

  shortcut({ key = "z", shiftKey = false, isComposing = false } = {}) {
    const event = new Event("keydown", { cancelable: true });
    this.dispatchEvent(
      Object.assign(event, { key, metaKey: true, shiftKey, isComposing }),
    );
    return event.defaultPrevented;
  }
}

test("undo groups contiguous typing and keeps a new selection as a separate step", () => {
  const body = new Editor();
  bindOverrideEditorHistory(body).reset(true);
  body.change("[1]", 2, "insertText");
  body.change("[12]", 3, "insertText");
  body.setSelectionRange(1, 3, "backward");
  body.change("[3]", 2, "insertText");

  assert.equal(body.shortcut(), true);
  assert.equal(body.value, "[12]");
  assert.deepEqual(
    [body.selectionStart, body.selectionEnd, body.selectionDirection],
    [1, 3, "backward"],
  );
  body.shortcut();
  assert.equal(body.value, "[]");
  body.shortcut({ key: "Z", shiftKey: true });
  body.shortcut({ key: "Z", shiftKey: true });
  assert.equal(body.value, "[3]");
});

test("composition is one editing step and its own key events are left to the IME", () => {
  const body = new Editor();
  bindOverrideEditorHistory(body).reset(true);
  body.change('[["a"]]', 4, "insertCompositionText");
  body.change('[["あ"]]', 4, "insertCompositionText");
  assert.equal(body.shortcut({ isComposing: true }), false);
  assert.equal(body.value, '[["あ"]]');
  body.dispatchEvent(new Event("compositionend"));
  body.change('[["あb"]]', 5, "insertText");

  body.shortcut();
  assert.equal(body.value, '[["あ"]]');
  body.shortcut();
  assert.equal(body.value, "[]");
});

test("history is isolated to the open draft and shortcuts cannot edit it while saving", () => {
  const body = new Editor();
  const { reset } = bindOverrideEditorHistory(body);
  assert.equal(body.shortcut(), false);
  reset(true);
  body.change("[1]", 2, "insertFromPaste");

  body.readOnly = true;
  assert.equal(body.shortcut(), true);
  assert.equal(body.value, "[1]");
  body.readOnly = false;
  body.shortcut();
  assert.equal(body.value, "[]");

  reset(false);
  reset(true);
  assert.equal(body.shortcut({ shiftKey: true }), true);
  assert.equal(body.value, "[]");
});
