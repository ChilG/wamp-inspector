const MAX_UNDO_STEPS = 50;
const MAX_UNDO_CHARACTERS = 4_194_304;
const TYPING_INTERVAL_MS = 1000;
const TYPING_INPUTS = new Set([
  "insertText",
  "deleteContentBackward",
  "deleteContentForward",
]);

/** @param {HTMLTextAreaElement} body */
export function bindOverrideEditorHistory(body) {
  function snapshot() {
    return {
      value: body.value,
      start: body.selectionStart,
      end: body.selectionEnd,
      direction: body.selectionDirection,
    };
  }

  /** @typedef {ReturnType<typeof snapshot>} Snapshot */
  /** @type {Snapshot[]} */
  let undo = [];
  /** @type {Snapshot[]} */
  let redo = [];
  /** @type {Snapshot | null} */
  let current = null;
  /** @type {Snapshot | null} */
  let beforeInput = null;
  /** @type {{ type: string, time: number } | null} */
  let lastEdit = null;

  /** @param {Snapshot} entry */
  function remember(entry) {
    let characters = entry.value.length;
    undo = [
      entry,
      ...undo.slice(0, MAX_UNDO_STEPS - 1).filter(({ value }) => {
        characters += value.length;
        return characters <= MAX_UNDO_CHARACTERS;
      }),
    ];
  }

  body.addEventListener("beforeinput", () => {
    if (current && !body.readOnly) beforeInput = snapshot();
  });

  body.addEventListener("input", (event) => {
    const previous = beforeInput ?? current;
    beforeInput = null;
    if (!current || !previous || body.readOnly || body.value === current.value)
      return;

    const { inputType, timeStamp } = event;
    const isComposition = inputType === "insertCompositionText";
    const continuesEdit =
      lastEdit?.type === inputType &&
      (isComposition ||
        (TYPING_INPUTS.has(inputType) &&
          timeStamp - lastEdit.time <= TYPING_INTERVAL_MS &&
          previous.start === previous.end &&
          previous.start === current.start &&
          previous.end === current.end));

    if (!continuesEdit) remember(previous);
    redo = [];
    current = snapshot();
    lastEdit = { type: inputType, time: timeStamp };
  });

  function endEdit() {
    lastEdit = null;
    beforeInput = null;
  }

  body.addEventListener("compositionend", endEdit);
  body.addEventListener("blur", endEdit);

  body.addEventListener("keydown", (event) => {
    if (
      !current ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.metaKey === event.ctrlKey
    )
      return;

    const key = event.key.toLowerCase();
    const isRedo =
      (key === "z" && event.shiftKey) ||
      (key === "y" && event.ctrlKey && !event.shiftKey);
    if (key !== "z" && !isRedo) return;

    // Chrome's native undo history can include edits in the separate Find field.
    event.preventDefault();
    if (body.readOnly) return;

    const [entry, ...remaining] = isRedo ? redo : undo;
    if (!entry) return;

    if (isRedo) {
      remember(snapshot());
      redo = remaining;
    } else {
      redo = [snapshot(), ...redo];
      undo = remaining;
    }

    endEdit();
    current = entry;
    body.value = entry.value;
    body.setSelectionRange(entry.start, entry.end, entry.direction);
    body.dispatchEvent(new Event("input", { bubbles: true }));
  });

  /** @param {boolean} editing */
  function reset(editing) {
    current = editing ? snapshot() : null;
    undo = [];
    redo = [];
    endEdit();
  }

  /** @param {string} value */
  function replace(value) {
    if (!current || body.readOnly || value === body.value) return;
    beforeInput = snapshot();
    body.value = value;
    body.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertReplacementText",
      }),
    );
  }

  return { reset, replace };
}
