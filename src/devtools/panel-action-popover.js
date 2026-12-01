const actionInvokers = new WeakMap();

function positionActionPopover(button, popover) {
  const { top, right, bottom } = button.getBoundingClientRect();
  const above = window.innerHeight - bottom < 44;
  popover.toggleAttribute("data-above", above);
  popover.style.setProperty(
    "--action-top",
    `${above ? top - 4 : bottom + 4}px`,
  );
  popover.style.setProperty(
    "--action-right",
    `${Math.max(8, window.innerWidth - right)}px`,
  );
}

export function dismissPopover(popover, invoker, fallback) {
  const active = document.activeElement;
  const restore = active === invoker || popover.contains(active);
  popover.hidePopover();
  if (restore && fallback?.checkVisibility())
    fallback.focus({ preventScroll: true });
}

export function bindActionPopover(button, popover, fallback) {
  actionInvokers.set(popover, { button, fallback });
  button.addEventListener("click", (event) => {
    if (button.getAttribute("aria-disabled") === "true") {
      event.preventDefault();
      return;
    }
    positionActionPopover(button, popover);
  });
}

export function resizeActionPopovers() {
  for (const popover of document.querySelectorAll(
    ".action-popover:popover-open",
  )) {
    const { button, fallback } = actionInvokers.get(popover);
    if (button.checkVisibility()) positionActionPopover(button, popover);
    else dismissPopover(popover, button, fallback);
  }
}
