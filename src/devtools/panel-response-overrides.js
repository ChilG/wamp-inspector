import { sendCaptureRequest } from "../shared/capture-client.js";

const oneShotLabels = {
  saved: "Override saved · Waiting for frame confirmation",
  "waiting-socket": "Override ready · Waiting for a WAMP WebSocket",
  "waiting-call": "Override ready · Waiting for matching CALL",
};

const persistentLabels = {
  saved: "Override enabled · Waiting for frame confirmation",
  "waiting-socket": "Override enabled · Waiting for a WAMP WebSocket",
  "waiting-call": "Override enabled · Waiting for matching CALL",
  disabled: "Override disabled",
};

function text(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function describeOverride(override, status, target) {
  const summary = override
    ? `${override.procedure} · ${override.topic ?? "No topic"}`
    : "";
  text(target, summary);
  status.title = override
    ? `${summary}\nCaptured from ${override.endpoint}`
    : "";
}

function showError(error, message = "") {
  text(error, message);
  error.hidden = !message;
}

export function bindResponseOverrides({ tabId, onChange }) {
  const bar = document.querySelector("#pending-override-bar");
  const status = document.querySelector("#pending-override-status");
  const state = document.querySelector("#pending-override-state");
  const target = document.querySelector("#pending-override-target");
  const details = document.querySelector("#persistent-overrides");
  const summary = document.querySelector("#persistent-overrides-summary");
  const search = document.querySelector("#message-search");
  const openSearch = document.querySelector("#show-search");
  const count = document.querySelector("#persistent-overrides-count");
  const activeCount = document.querySelector("#persistent-overrides-active");
  const list = document.querySelector("#persistent-override-list");
  const template = document.querySelector("#persistent-override-template");
  const views = new Map();

  function updateSummary() {
    let active = 0;
    for (const { override } of views.values())
      if (override.state !== "disabled") active += 1;
    details.hidden = views.size === 0;
    text(count, `Response Overrides (${views.size})`);
    text(activeCount, `${active} enabled`);
  }

  function updateView(view, override) {
    if (view.override.state !== override.state) showError(view.error);
    view.override = override;
    const enabled = override.state !== "disabled";
    view.item.toggleAttribute("data-enabled", enabled);
    text(view.state, persistentLabels[override.state]);
    describeOverride(override, view.status, view.target);
    text(view.toggle, enabled ? "Disable override" : "Enable override");
  }

  function removeView(token, view) {
    const wasFocused = view.item.contains(document.activeElement);
    view.item.remove();
    views.delete(token);
    if (wasFocused) {
      const next = views.size
        ? summary
        : search.checkVisibility()
          ? search
          : openSearch;
      next.focus();
    }
  }

  async function manageOverride(view, request, onSuccess, failure) {
    if (view.toggle.hasAttribute("aria-disabled")) return;
    const actions = [view.toggle, view.remove];
    for (const action of actions) action.setAttribute("aria-disabled", "true");
    showError(view.error);
    try {
      const reply = await sendCaptureRequest({
        ...request,
        tabId,
        token: view.override.token,
      });
      if (!reply?.ok) throw new Error(failure);
      onSuccess();
      updateSummary();
    } catch {
      showError(view.error, failure);
    } finally {
      for (const action of actions) action.removeAttribute("aria-disabled");
      onChange();
    }
  }

  function createView(override) {
    const item = template.content.firstElementChild.cloneNode(true);
    const toggle = item.querySelector(".persistent-override-toggle");
    const remove = item.querySelector(".persistent-override-delete");
    const error = item.querySelector(".persistent-override-error");
    const target = item.querySelector(".persistent-override-target");
    target.id = `persistent-override-target-${override.token}`;
    toggle.setAttribute("aria-describedby", target.id);
    remove.setAttribute("aria-describedby", target.id);
    const view = {
      item,
      toggle,
      remove,
      error,
      target,
      override,
      state: item.querySelector(".persistent-override-state"),
      status: item.querySelector(".persistent-override-status"),
    };
    toggle.addEventListener("click", () => {
      const { state } = view.override;
      const enabled = state === "disabled";
      void manageOverride(
        view,
        { type: "set-response-override-enabled", enabled },
        () => {
          if (view.override.state === state)
            updateView(view, {
              ...view.override,
              state: enabled ? "saved" : "disabled",
            });
        },
        "Unable to update this override. Try again.",
      );
    });
    remove.addEventListener("click", () => {
      void manageOverride(
        view,
        { type: "delete-response-override" },
        () => {
          if (views.get(override.token) === view)
            removeView(override.token, view);
        },
        "Unable to delete this override. Try again.",
      );
    });
    views.set(override.token, view);
    list.append(item);
    return view;
  }

  return (overrides) => {
    const oneShot = overrides.find(({ token }) => !token);
    bar.hidden = !oneShot;
    text(state, oneShot ? oneShotLabels[oneShot.state] : "");
    describeOverride(oneShot, status, target);

    const tokens = new Set();
    for (const override of overrides) {
      if (!override.token) continue;
      tokens.add(override.token);
      updateView(views.get(override.token) ?? createView(override), override);
    }
    for (const [token, view] of views) {
      if (tokens.has(token)) continue;
      removeView(token, view);
    }
    updateSummary();
  };
}
