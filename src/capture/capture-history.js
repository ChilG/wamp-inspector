import { readWampFrame } from "../shared/wamp-frame.js";

/** @typedef {import("../shared/capture-contracts.js").CapturedFrame} CapturedFrame */

const MAX_FRAMES_PER_TYPE = 1000;
const MAX_ORIGINAL_RESULTS = 128;
const MAX_ORIGINAL_RESULT_CHARACTERS = 8 * 1024 * 1024;
const MAX_SAVED_OVERRIDES = 64;
const MAX_SAVED_OVERRIDE_CHARACTERS = 4 * 1_048_576;
/** @type {WeakMap<FrameHistory, Map<string, Set<symbol>>>} */
const pendingOverrideSaves = new WeakMap();

export class FrameHistory {
  /** @type {Map<number, CapturedFrame>} */
  #frames = new Map();
  /** @type {Map<string, {ids: number[], writeIndex: number}>} */
  #buckets = new Map();
  #nextId = 0;
  /** @type {Map<number, number>} */
  #originalResults = new Map();
  #originalCharacters = 0;

  /** @param {CapturedFrame} frame */
  add(frame) {
    const type = readWampFrame(frame).knownType ?? "UNKNOWN";
    let bucket = this.#buckets.get(type);
    if (!bucket) {
      bucket = { ids: [], writeIndex: 0 };
      this.#buckets.set(type, bucket);
    }

    const id = this.#nextId++;
    // Each type cycles through its slots while the map retains capture order across types.
    const evictedId = bucket.ids[bucket.writeIndex];
    if (evictedId !== undefined) {
      this.#frames.delete(evictedId);
      this.#forgetOriginal(evictedId);
    }
    bucket.ids[bucket.writeIndex] = id;
    bucket.writeIndex = (bucket.writeIndex + 1) % MAX_FRAMES_PER_TYPE;
    this.#frames.set(id, frame);

    const characters = frame.originalResultBody?.length;
    if (!characters) return;
    this.#originalResults.set(id, characters);
    this.#originalCharacters += characters;

    for (const oldest of this.#originalResults.keys()) {
      if (
        this.#originalResults.size <= MAX_ORIGINAL_RESULTS &&
        this.#originalCharacters <= MAX_ORIGINAL_RESULT_CHARACTERS
      )
        break;
      this.#forgetOriginal(oldest);
      const captured = this.#frames.get(oldest);
      if (captured) {
        const { originalResultBody, ...delivered } = captured;
        this.#frames.set(oldest, delivered);
      }
    }
  }

  /** @param {number} id */
  #forgetOriginal(id) {
    this.#originalCharacters -= this.#originalResults.get(id) ?? 0;
    this.#originalResults.delete(id);
  }

  get size() {
    return this.#frames.size;
  }

  toArray() {
    return Array.from(this.#frames.values());
  }
}

/** @param {FrameHistory} history @param {string} sourceKey */
export function beginOverrideSave(history, sourceKey) {
  const pending = pendingOverrideSaves.get(history) ?? new Map();
  pendingOverrideSaves.set(history, pending);
  const attempts = pending.get(sourceKey) ?? new Set();
  pending.set(sourceKey, attempts);
  const attempt = Symbol();
  attempts.add(attempt);

  /** @param {boolean} accepted */
  return (accepted) => {
    if (!attempts.has(attempt)) return false;
    if (accepted) {
      // A later accepted apply supersedes earlier acknowledgements for this source.
      for (const earlier of attempts) {
        attempts.delete(earlier);
        if (earlier === attempt) break;
      }
    } else {
      attempts.delete(attempt);
    }
    if (!attempts.size) pending.delete(sourceKey);
    if (!pending.size) pendingOverrideSaves.delete(history);
    return accepted;
  };
}

/** @template {{savedOverrides: Map<string, string | null>}} SocketRecord @param {SocketRecord} socket @param {string} sourceKey @param {string | null} resultBody */
export function withSavedOverride(socket, sourceKey, resultBody) {
  const savedOverrides = new Map(socket.savedOverrides);
  savedOverrides.delete(sourceKey);
  savedOverrides.set(sourceKey, resultBody);
  let characters = 0;
  for (const body of savedOverrides.values()) characters += body?.length ?? 0;
  for (const [oldest, body] of savedOverrides) {
    if (
      savedOverrides.size <= MAX_SAVED_OVERRIDES &&
      characters <= MAX_SAVED_OVERRIDE_CHARACTERS
    )
      break;
    characters -= body?.length ?? 0;
    savedOverrides.delete(oldest);
  }
  return { ...socket, savedOverrides };
}
