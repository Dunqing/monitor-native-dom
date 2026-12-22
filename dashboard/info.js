// Info buttons: an explanation stays out of the way until its "i" is pressed. They are plain
// popovers, so Escape or a press elsewhere closes them.

const width = 320;
const margin = 16;
let count = 0;

/** An info button and its popover, to append side by side. `content` is text and nodes. */
export function info(create, label, ...content) {
  const tip = create("div", undefined, "tip");
  tip.id = `tip-${++count}`;
  tip.setAttribute("popover", "");
  tip.append(...content);
  const button = create("button", undefined, "info");
  button.type = "button";
  button.setAttribute("aria-label", label);
  button.setAttribute("popovertarget", tip.id);
  return [button, tip];
}

/** Places each popover under its button as it opens, the page's own ones included. */
export function placeInfo(document) {
  document.addEventListener(
    "beforetoggle",
    ({ target, newState }) => {
      if (newState !== "open" || !target.matches(".tip")) return;
      const button = document.querySelector(`[popovertarget="${target.id}"]`);
      if (!button) return;
      const view = document.defaultView;
      const { left, bottom } = button.getBoundingClientRect();
      const room = document.documentElement.clientWidth - 2 * margin;
      const place = Math.min(left, margin + room - Math.min(width, room));
      target.style.left = `${Math.max(margin, place) + view.scrollX}px`;
      target.style.top = `${bottom + 4 + view.scrollY}px`;
    },
    true
  );
}
