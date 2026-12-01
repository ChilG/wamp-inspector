/** @param {string} name */
export function createControlIcon(name) {
  const icon = document.createElement("span");
  icon.className = "icon";
  icon.dataset.icon = name;
  icon.setAttribute("aria-hidden", "true");
  return icon;
}
