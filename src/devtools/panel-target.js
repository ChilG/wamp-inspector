function readId(value) {
  if (value === null || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

export function readPanelTarget(inspectedTabId, search) {
  if (Number.isSafeInteger(inspectedTabId) && inspectedTabId >= 0) {
    return { kind: "devtools", tabId: inspectedTabId };
  }

  const params = new URLSearchParams(search);
  const tabId = readId(params.get("tabId"));
  const frameId = readId(params.get("frameId"));
  const socketId = readId(params.get("socketId"));
  if (tabId === null || frameId === null || socketId === null) return null;
  return {
    kind: "tab",
    tabId,
    socket: {
      id: socketId,
      frameId,
      documentId: params.get("documentId") || null,
    },
  };
}

export function observeTabTarget(
  tabId,
  { onUrl, onNavigate, onClosed },
  { tabs, webNavigation } = chrome,
) {
  let stopped = false;
  let urlUpdated = false;

  function update(id, { url }) {
    if (id !== tabId || typeof url !== "string") return;
    urlUpdated = true;
    onUrl(url);
  }

  function navigate(details) {
    if (details.tabId !== tabId || details.frameId !== 0) return;
    if (details.documentLifecycle && details.documentLifecycle !== "active")
      return;
    urlUpdated = true;
    onNavigate(details.url);
  }

  function close(id) {
    if (id !== tabId || stopped) return;
    stop();
    onClosed();
  }

  function replace(_addedId, removedId) {
    close(removedId);
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    tabs.onUpdated.removeListener(update);
    tabs.onRemoved.removeListener(close);
    tabs.onReplaced.removeListener(replace);
    webNavigation.onCommitted.removeListener(navigate);
  }

  tabs.onUpdated.addListener(update);
  tabs.onRemoved.addListener(close);
  tabs.onReplaced.addListener(replace);
  webNavigation.onCommitted.addListener(navigate);
  const ready = tabs.get(tabId).then(
    ({ url }) => {
      if (stopped) return false;
      if (!urlUpdated) onUrl(url);
      return true;
    },
    () => {
      close(tabId);
      return false;
    },
  );

  return { ready, stop };
}
