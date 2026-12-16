export function hidesAfterPress(trigger: HTMLElement, hide: () => void): () => boolean {
  let pressed = false;
  trigger.addEventListener("click", () => {
    pressed = true;
    hide();
  });
  trigger.addEventListener("pointerenter", () => {
    pressed = false;
  });
  trigger.addEventListener("focusin", (event) => {
    if (event.target instanceof Element && event.target.matches(":focus-visible")) pressed = false;
  });
  return () => pressed;
}
