export const MAX_EDITED_BODY = 1_048_576;

const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[[\]{},:]|[^\s[\]{},:"]+/g;
const OPENERS = new Set(["[", "{"]);
const CLOSERS = new Set(["]", "}"]);

/** @param {string} source */
export function formatOverrideJson(source) {
  if (source.length > MAX_EDITED_BODY)
    return {
      error: "Edited JSON must be 1,048,576 characters or less.",
      invalid: true,
    };

  try {
    JSON.parse(source);
  } catch {
    return { error: "Enter valid JSON.", invalid: true };
  }

  // Reuse the source tokens so formatting preserves exact numbers, escapes,
  // and all object keys in their original order.
  let formatted = "";
  let depth = 0;
  let previous = "";
  for (const [token] of source.matchAll(JSON_TOKEN)) {
    const closing = CLOSERS.has(token);
    if (closing) depth--;
    const previousOpens = OPENERS.has(previous);
    const lineBreak =
      previous === "," || (closing ? !previousOpens : previousOpens);
    const padding = lineBreak ? 1 + depth * 2 : Number(previous === ":");
    if (formatted.length + padding + token.length > MAX_EDITED_BODY)
      return { error: "Formatted JSON would exceed 1,048,576 characters." };

    if (lineBreak) formatted += "\n" + " ".repeat(padding - 1);
    else if (padding) formatted += " ";
    formatted += token;
    if (OPENERS.has(token)) depth++;
    previous = token;
  }
  return { value: formatted };
}
