/** @typedef {NonNullable<ReturnType<import("./reload-overrides.js").ReloadOverrides["inspect"]>>} PendingOverride */

/** @param {import("./reload-overrides.js").ReloadOverrides | import("./reload-override-storage.js").StoredReloadOverrides} overrides */
export function watchOverrideRoutes(overrides) {
  chrome.webNavigation.onHistoryStateUpdated?.addListener((details) => {
    if (details.documentLifecycle !== "active") return;
    void Promise.resolve(overrides.updateRoute(details)).catch(() => {
      console.warn("WAMP Inspector: could not save the new override route.");
    });
  });
}

/** @param {import("./reload-overrides.js").ReloadOverrides | import("./reload-override-storage.js").StoredReloadOverrides} overrides @param {chrome.webNavigation.WebNavigationTransitionCallbackDetails} page */
export function commitOverridePage(
  overrides,
  { tabId, url, transitionType, documentId },
) {
  void Promise.resolve(
    overrides.navigate(tabId, url, transitionType, documentId),
  ).catch(() => {
    console.warn("WAMP Inspector: could not save override navigation.");
  });
}

/** @type {Map<number, Promise<void>>} */
const overrideEdits = new Map();

/** @template T @param {number} tabId @param {() => Promise<T>} edit */
export function runOverrideEdit(tabId, edit) {
  const operation = (overrideEdits.get(tabId) ?? Promise.resolve()).then(edit);
  const settled = operation.then(
    () => {},
    () => {},
  );
  overrideEdits.set(tabId, settled);
  void settled.then(() => {
    if (overrideEdits.get(tabId) === settled) overrideEdits.delete(tabId);
  });
  return operation;
}

/** @param {PendingOverride} entry @param {boolean} [retire] */
export async function syncPersistentOverride({ owner, rule }, retire = false) {
  if (!rule.persistent) return false;
  const configuration = retire
    ? {
        ...rule,
        persistent: { enabled: false, revision: rule.persistent.revision + 1 },
      }
    : rule;
  try {
    const reply = await chrome.tabs.sendMessage(
      owner.tabId,
      { type: "sync-persistent-override", rule: configuration },
      { documentId: owner.documentId },
    );
    return reply?.ok === true;
  } catch {
    // A replacement document retrieves the saved setting at document_start.
    return false;
  }
}

/** @param {PendingOverride} entry */
export async function retireOverride(entry) {
  if (entry.rule.persistent) return syncPersistentOverride(entry, true);
  const { owner, rule } = entry;
  try {
    await chrome.tabs.sendMessage(
      owner.tabId,
      { type: "cancel-one-shot-override", token: rule.token },
      { documentId: owner.documentId },
    );
  } catch {
    // The original document has already been replaced.
  }
}
