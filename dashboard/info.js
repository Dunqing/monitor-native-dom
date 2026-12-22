// Info buttons: an explanation stays out of the way until its "i" is pressed. They are plain
// popovers, so Escape or a press elsewhere closes them.

const width = 320;
const margin = 16;
const gap = 4;

/**
 * An info button and its popover, to append side by side. `content` is text and nodes. `id` names
 * the popover on the page and stays the same when it is drawn again, so `openTip` can reopen it.
 */
export function info(create, id, label, ...content) {
  const tip = create("div", undefined, "tip");
  tip.id = `tip-${id.replace(/[^A-Za-z0-9]+/g, "-")}`;
  tip.setAttribute("popover", "");
  tip.append(...content);
  const button = create("button", undefined, "info");
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.setAttribute("popovertarget", tip.id);
  return [button, tip];
}

const buttonOf = (tip) => tip.ownerDocument.querySelector(`[popovertarget="${tip.id}"]`);

/** Under its button, or above it where only that fits, and inside the window. */
function place(tip) {
  const button = buttonOf(tip);
  if (!button) return;
  const { scrollX, scrollY, innerHeight } = tip.ownerDocument.defaultView;
  const { left, top, bottom } = button.getBoundingClientRect();
  const room = tip.ownerDocument.documentElement.clientWidth - 2 * margin;
  const x = Math.min(left, margin + room - Math.min(width, room));
  tip.style.left = `${Math.max(margin, x) + scrollX}px`;
  // It has no height until it shows, so lay it out for the measurement.
  tip.style.display = "block";
  const { height } = tip.getBoundingClientRect();
  tip.style.display = "";
  const lowest = innerHeight - margin - height;
  const above = top - gap - height;
  // Scrolled away with its button, it stays with the button rather than coming back into view.
  const away = bottom < 0 || top > innerHeight;
  const below = away || bottom + gap <= lowest;
  const y = below ? bottom + gap : Math.max(margin, above >= margin ? above : lowest);
  tip.style.top = `${y + scrollY}px`;
}

/** The open popover. Browsers without popovers also reject the selector, so don't ask them. */
const openTip = (document) =>
  document.defaultView.HTMLElement.prototype.showPopover &&
  document.querySelector(".tip:popover-open");

/** Places each popover as it opens and when the window's width changes, the page's own included. */
export function placeInfo(document) {
  document.addEventListener(
    "beforetoggle",
    ({ target, newState }) => {
      if (newState === "open" && target.matches(".tip")) place(target);
    },
    true
  );
  // Only the width: a phone's address bar sliding away changes the height while scrolling.
  let { clientWidth } = document.documentElement;
  document.defaultView.addEventListener("resize", () => {
    if (document.documentElement.clientWidth === clientWidth) return;
    clientWidth = document.documentElement.clientWidth;
    const tip = openTip(document);
    if (tip) place(tip);
  });
}

/** Closes the open popover, before what it belongs to goes out of view. */
export const closeInfo = (document) => openTip(document)?.hidePopover();

/**
 * Runs `render`, which replaces part of the page, and keeps the open popover, if any, with its
 * button: reopened if it was drawn again, moved if the page above it changed height.
 */
export function keepInfo(document, render) {
  const tip = openTip(document);
  const inside = tip?.contains(document.activeElement);
  const result = render();
  if (tip?.isConnected) place(tip);
  else if (tip) {
    const next = document.getElementById(tip.id);
    if (!next) return result;
    // Closing it gives the focus back to what had it at opening.
    if (inside) buttonOf(next).focus({ preventScroll: true });
    next.showPopover({ source: buttonOf(next) });
  }
  return result;
}
