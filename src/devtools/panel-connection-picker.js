import { syncChildren } from "./panel-search.js";
import { dismissPopover } from "./panel-action-popover.js";

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

const stateLabels = {
  OPEN: "Open",
  CONNECTING: "Connecting",
  CLOSING: "Closing",
  CLOSED: "Closed",
};

function stateLabel(state) {
  return Object.hasOwn(stateLabels, state) ? stateLabels[state] : "Unknown";
}

export function socketKey(socket) {
  const key = `${socket.frameId ?? 0}:${socket.id}`;
  return socket.documentId ? `${key}:${socket.documentId}` : key;
}

export function updateSocketView(view, socket, formatConnectionTime) {
  view.socket = socket;
  const state = stateLabel(socket.state);
  const address =
    typeof socket.url === "string" && socket.url
      ? socket.url
      : "Unknown endpoint";
  const endpoint = address.replace(/^wss?:\/\//, "");
  const frame = `Frame ${socket.frameId ?? 0}`;
  const time = formatConnectionTime(socket.createdAt);
  const status = view.item.querySelector(".status");
  const stateCode = socket.state ?? "";
  view.presentation = { address, endpoint, frame, state, stateCode, time };

  setText(view.item.querySelector("code"), endpoint);
  setText(status, state);
  status.dataset.state = stateCode;
  setText(view.item.querySelector(".frame"), frame);
  setText(view.item.querySelector("time"), time);
  view.button.title = address;
  setText(view.option, `${endpoint} · ${frame} · ${state} · ${time}`);
}

export function compareSockets(first, second) {
  const openFirst =
    Number(second.state === "OPEN") - Number(first.state === "OPEN");
  return (
    openFirst ||
    (Date.parse(second.createdAt) || 0) - (Date.parse(first.createdAt) || 0)
  );
}

export function bindSocketMetadata(socketDetails, metadata) {
  const buttons = document.querySelectorAll(".socket-details-trigger");
  let visibleMetadata = "";
  let invoker;
  for (const button of buttons) {
    button.addEventListener("click", () => {
      invoker = button;
    });
  }
  window.addEventListener("resize", () => {
    if (!socketDetails.matches(":popover-open") || invoker?.checkVisibility())
      return;
    const fallback = [...buttons].find((button) => button.checkVisibility());
    dismissPopover(socketDetails, invoker, fallback);
  });
  return (socket) => {
    for (const button of buttons) button.hidden = !socket;
    if (!socket) {
      if (socketDetails.matches(":popover-open")) socketDetails.hidePopover();
      return;
    }

    const fields = [
      ["Endpoint", socket.url || "Unknown endpoint"],
      ["State", stateLabel(socket.state)],
      ["Frame", socket.frameId ?? 0],
      ["Protocol", socket.protocol],
      ["Requested", socket.requestedProtocols],
      ["Extensions", socket.extensions],
      ["Last event", socket.eventType],
    ];
    const signature = JSON.stringify(fields);
    if (signature === visibleMetadata) return;
    visibleMetadata = signature;
    metadata.replaceChildren(
      ...fields.map(([heading, value]) => {
        const group = document.createElement("div");
        const term = document.createElement("dt");
        const detail = document.createElement("dd");
        setText(term, heading);
        setText(detail, value || (value === 0 ? "0" : "—"));
        group.append(term, detail);
        return group;
      }),
    );
  };
}

export function bindPreviewContext(panel) {
  const messageLabel = panel.querySelector("#short-preview-message");
  const targetLabel = panel.querySelector("#short-preview-target");
  const state = panel.querySelector("#short-preview-state");
  return (message, connection) => {
    const label =
      message?.id == null ? message?.type : `${message.type} #${message.id}`;
    const target = [message?.summary, message?.topic]
      .filter(Boolean)
      .join(" · ");
    setText(messageLabel, label ?? "");
    setText(targetLabel, target);
    targetLabel.title = target;
    state.hidden = !connection;
    state.dataset.state = connection?.stateCode ?? "";
    setText(state, connection?.state ?? "");
  };
}

export function bindConnectionPicker(container, chooseSocket) {
  const select = container.querySelector("#socket-picker");
  const openGroup = select.querySelector("#pick-open");
  const closedGroup = select.querySelector("#pick-closed");
  const endpoint = container.querySelector("#socket-picker-endpoint");
  const meta = container.querySelector("#socket-picker-meta");
  const status = container.querySelector("#socket-picker-status");
  const frame = meta.querySelector(".frame");
  const time = meta.querySelector("time");
  const empty = new Option("No connections", "");
  const prompt = new Option("Select a connection", "");
  prompt.disabled = true;

  select.addEventListener("change", () => chooseSocket(select.value));

  return {
    setOptions(open, closed) {
      syncChildren(openGroup, open);
      syncChildren(closedGroup, closed);
      openGroup.hidden = open.length === 0;
      closedGroup.hidden = closed.length === 0;
      select.disabled = openGroup.hidden && closedGroup.hidden;
      if (select.disabled) {
        if (!empty.isConnected) select.prepend(empty);
      } else {
        empty.remove();
      }
    },
    setSelected(view) {
      if (!view && !select.disabled) {
        if (!prompt.isConnected) select.prepend(prompt);
      } else {
        prompt.remove();
      }
      const value = view?.option.value ?? "";
      if (select.value !== value) select.value = value;

      const connection = view?.presentation;
      setText(
        endpoint,
        connection?.endpoint ?? (select.disabled ? empty.text : prompt.text),
      );
      meta.hidden = !connection;
      select.title = connection?.address ?? "";
      if (!connection) return;
      setText(status, connection.state);
      status.dataset.state = connection.stateCode;
      setText(frame, connection.frame);
      setText(time, connection.time);
    },
  };
}
