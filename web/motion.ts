/**
 * Small motion helpers shared by the shop and the admin. No dependency and no inline style attributes, so the
 * content security policy stays as it is. Every helper starts from what is currently on screen, which makes a
 * reversed or repeated action continue instead of jumping, and does nothing visible under reduced motion.
 */
export const reducedMotion = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = (): boolean => window.matchMedia("(hover: hover) and (pointer: fine)").matches;
const easeOut = "cubic-bezier(.2,.8,.2,1)";
const rendered = (element: Element): boolean => element.getClientRects().length > 0;

/** Keyboard activation gets the same press as the :active pointer state. */
export function enableKeyboardPress(): void {
  let pressed: Element | null = null;
  const release = (): void => { pressed?.classList.remove("is-pressed"); pressed = null; };
  document.addEventListener("keydown", event => {
    if (event.repeat || (event.key !== "Enter" && event.key !== " ") || !(event.target instanceof Element)) return;
    release(); pressed = event.target.closest("button:not(:disabled)"); pressed?.classList.add("is-pressed");
  });
  document.addEventListener("keyup", release);
  document.addEventListener("focusout", release);
}
/** Finishes a press on a control that was redrawn while it was held down. */
export function releasePress(element: Element): void {
  if (!reducedMotion()) element.animate([{ scale: ".96" }, { scale: "1" }], { duration: 240, easing: "cubic-bezier(.34,1.56,.64,1)" });
}

interface Counter { value: number; target: number; frame: number; element: HTMLElement; format: (value: number) => string; roll: boolean }
const counters = new Map<string, Counter>();
function settleCounter(counter: Counter): void {
  const text = counter.format(counter.target), final = counter.element.querySelector(".counter-final");
  if (final && final.textContent === text) { counter.element.querySelector(".counter-visual")?.remove(); final.classList.remove("sr-only"); }
  else if (counter.element.textContent !== text) counter.element.textContent = text;
}
function drawCounter(counter: Counter): void {
  const visual = counter.element.querySelector<HTMLElement>(".counter-visual"); if (!visual) return;
  if (!counter.roll) { visual.textContent = counter.format(Math.round(counter.value)); return; }
  const low = Math.floor(counter.value), offset = counter.value - low;
  const digits = [low, low + 1].map((value, index) => {
    const digit = document.createElement("span"); digit.textContent = counter.format(value);
    digit.style.transform = `translateY(${(index - offset) * 100}%)`; return digit;
  });
  visual.replaceChildren(...digits);
}
/**
 * Counts from the figure currently shown to the new one. Assistive technology only ever finds the final value.
 * The key identifies the figure, so it keeps counting even when its element is rebuilt.
 */
export function countTo(key: string, element: HTMLElement, target: number, format: (value: number) => string, roll = false): void {
  const counter = counters.get(key) ?? { value: 0, target: 0, frame: 0, element, format, roll };
  counters.set(key, counter);
  const unchanged = counter.target === target && counter.element === element;
  Object.assign(counter, { element, format, roll, target });
  if (unchanged && counter.frame) return;
  if (counter.frame) { cancelAnimationFrame(counter.frame); counter.frame = 0; }
  if (counter.value === target || reducedMotion() || document.hidden || !rendered(element)) { counter.value = target; settleCounter(counter); return; }
  const final = document.createElement("span"); final.className = "counter-final sr-only"; final.textContent = format(target);
  const visual = document.createElement("span"); visual.className = `counter-visual${roll ? " counter-roll" : ""}`; visual.setAttribute("aria-hidden", "true");
  element.replaceChildren(final, visual); drawCounter(counter);
  const from = counter.value, start = performance.now(), duration = 350;
  const step = (now: number): void => {
    const progress = Math.max(0, Math.min(1, (now - start) / duration));
    counter.value = from + (target - from) * (1 - (1 - progress) ** 3);
    if (progress === 1) { counter.value = target; counter.frame = 0; settleCounter(counter); return; }
    drawCounter(counter); counter.frame = requestAnimationFrame(step);
  };
  counter.frame = requestAnimationFrame(step);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  for (const counter of counters.values()) if (counter.frame) { cancelAnimationFrame(counter.frame); counter.frame = 0; counter.value = counter.target; settleCounter(counter); }
});

/** One indicator that travels between the items of a container. CSS transitions carry it, so it retargets by itself. */
export function createIndicator(container: HTMLElement, activeSelector: string): () => void {
  const mark = document.createElement("span"); mark.className = "tab-indicator"; mark.setAttribute("aria-hidden", "true");
  container.append(mark); container.classList.add("has-indicator");
  let place = "", visible = false;
  const update = (animate: boolean): void => {
    const active = container.querySelector<HTMLElement>(activeSelector);
    if (!active || !rendered(active)) { visible = false; mark.classList.remove("visible"); return; }
    const next = [active.offsetLeft, active.offsetTop, active.offsetWidth, active.offsetHeight].join();
    if (next === place && visible) return;
    const instant = !animate || !visible; place = next; visible = true;
    if (instant) mark.classList.add("instant");
    mark.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
    mark.style.width = `${active.offsetWidth}px`; mark.style.height = `${active.offsetHeight}px`;
    if (instant) { mark.getBoundingClientRect(); mark.classList.remove("instant"); }
    mark.classList.add("visible");
  };
  // Font loading, a language change or a resize moves the items themselves: follow at once instead of animating.
  const observer = new ResizeObserver(() => { update(false); });
  observer.observe(container); for (const child of container.children) if (child !== mark) observer.observe(child);
  return () => { update(true); };
}

const flights = new WeakMap<Element, Animation>();
/** FLIP: whatever `mutate` moves glides from its current visual position; items that appear fade in. */
export function flip(items: () => HTMLElement[], key: (item: HTMLElement) => string, mutate: () => void, enterX = 0): void {
  if (reducedMotion()) { mutate(); return; }
  const before = new Map<string, DOMRect>();
  for (const item of items()) { const box = item.getBoundingClientRect(); if (box.height) before.set(key(item), box); }
  mutate();
  const after = items(); for (const item of after) flights.get(item)?.cancel();
  const moves = after.map(item => ({ item, box: item.getBoundingClientRect(), old: before.get(key(item)) }));
  for (const { item, box, old } of moves) {
    if (!box.height) continue;
    const x = old ? old.left - box.left : enterX, y = old ? old.top - box.top : 0;
    if (old && Math.abs(x) < .5 && Math.abs(y) < .5) continue;
    const from = old ? { transform: `translate(${x}px, ${y}px)` } : { transform: `translateX(${x}px) scale(.96)`, opacity: "0" };
    flights.set(item, item.animate([from, { transform: "none", ...(old ? {} : { opacity: "1" }) }], { duration: 300, easing: easeOut }));
  }
}

/**
 * Brings the content of a step in from the side it lies on: forwards from the end of the reading direction, back from its start.
 * Reversing half way starts the other step at the matching offset, as if both sat on one track.
 */
export function createSlider(distance = 36): (element: HTMLElement, forward: boolean) => void {
  let running: { animation: Animation; from: number } | null = null;
  return (element, forward) => {
    const progress = running?.animation.playState === "running" ? running.animation.effect?.getComputedTiming().progress ?? 1 : 1;
    const residual = running ? running.from * (1 - progress) : 0;
    running?.animation.cancel(); running = null;
    if (reducedMotion() || !rendered(element)) return;
    const side = (document.documentElement.dir === "rtl" ? -1 : 1) * (forward ? 1 : -1);
    const from = Math.max(-distance, Math.min(distance, residual + side * distance));
    const animation = element.animate([{ transform: `translateX(${from}px)`, opacity: String(1 - Math.abs(from) / distance) }, { transform: "none", opacity: "1" }], { duration: 280, easing: easeOut });
    running = { animation, from };
  };
}

/** Lets native <details> cards grow and shrink. The native element keeps its keyboard behaviour and semantics. */
export function animateDetails(root: HTMLElement, selector: string): void {
  const active = new WeakMap<HTMLDetailsElement, { animation: Animation; opening: boolean }>();
  root.addEventListener("click", event => {
    const summary = event.target instanceof Element ? event.target.closest("summary") : null;
    const card = summary?.parentElement; if (!(card instanceof HTMLDetailsElement) || !card.matches(selector) || reducedMotion()) return;
    event.preventDefault();
    const current = active.get(card), opening = current ? !current.opening : !card.open, start = card.getBoundingClientRect().height;
    current?.animation.cancel(); card.open = opening; const end = card.getBoundingClientRect().height; card.open = true;
    card.classList.add("is-resizing");
    const animation = card.animate([{ height: `${start}px` }, { height: `${end}px` }], { duration: 280, easing: easeOut });
    active.set(card, { animation, opening });
    animation.onfinish = () => { card.open = opening; card.classList.remove("is-resizing"); active.delete(card); };
  });
}

/** Leans a call to action a few pixels towards a mouse. */
export function magnetic(element: HTMLElement, reach = 6): void {
  let centre: { x: number; y: number } | null = null;
  element.classList.add("magnetic");
  element.addEventListener("pointermove", event => {
    if (event.pointerType !== "mouse" || !finePointer() || reducedMotion()) return;
    if (!centre) {
      const box = element.getBoundingClientRect(), [x = 0, y = 0] = getComputedStyle(element).translate.split(" ").map(value => Number.parseFloat(value) || 0);
      centre = { x: box.left - x + box.width / 2, y: box.top - y + box.height / 2 };
    }
    const pull = (value: number, half: number): number => Math.max(-1, Math.min(1, value / half)) * reach;
    element.style.translate = `${pull(event.clientX - centre.x, element.offsetWidth / 2)}px ${pull(event.clientY - centre.y, element.offsetHeight / 2)}px`;
  });
  element.addEventListener("pointerleave", () => { centre = null; element.style.translate = ""; });
}
/** Moves the soft light drawn by the .spotlight styles. */
export function spotlight(element: HTMLElement): void {
  element.classList.add("spotlight");
  element.addEventListener("pointermove", event => {
    if (event.pointerType !== "mouse" || !finePointer() || reducedMotion()) return;
    const box = element.getBoundingClientRect(), entering = !element.classList.contains("is-lit");
    if (entering) element.classList.add("is-placing");
    element.style.setProperty("--light-x", `${event.clientX - box.left}px`); element.style.setProperty("--light-y", `${event.clientY - box.top}px`);
    if (entering) { element.getBoundingClientRect(); element.classList.remove("is-placing"); element.classList.add("is-lit"); }
  });
  element.addEventListener("pointerleave", () => { element.classList.remove("is-lit"); });
}

interface SortableOptions { row: string; handle: string; settle: (mutate: () => void) => void; move: (from: number, to: number) => void }
/** Vertical drag to reorder. Neighbours make room, and the row settles from where it was let go. */
export function sortable(list: HTMLElement, options: SortableOptions): void {
  let drag: { pointer: number; rows: HTMLElement[]; row: HTMLElement; from: number; to: number; tops: number[]; heights: number[]; base: number; startY: number; scroll: number } | null = null;
  const scroller = (): number => list.closest("dialog")?.scrollTop ?? window.scrollY;
  const finish = (commit: boolean): void => {
    if (!drag) return;
    const { rows, row, from, to, pointer } = drag; drag = null;
    if (list.hasPointerCapture(pointer)) list.releasePointerCapture(pointer);
    if (!row.isConnected) return;
    options.settle(() => {
      for (const item of rows) { item.style.translate = ""; item.classList.remove("is-shifting", "is-dragging"); }
      if (commit && to !== from) options.move(from, to);
    });
  };
  list.addEventListener("pointerdown", event => {
    const handle = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(options.handle) : null, row = handle?.closest<HTMLElement>(options.row);
    if (!handle || handle.disabled || !row || drag || event.button !== 0) return;
    event.preventDefault(); handle.focus({ preventScroll: true });
    const rows = [...list.querySelectorAll<HTMLElement>(options.row)], seen = rows.map(item => item.getBoundingClientRect().top);
    for (const item of rows) flights.get(item)?.cancel();
    const boxes = rows.map(item => item.getBoundingClientRect()), from = rows.indexOf(row);
    // A list that is still gliding is picked up exactly where it is.
    rows.forEach((item, index) => { item.style.translate = `0 ${seen[index]! - boxes[index]!.top}px`; });
    row.getBoundingClientRect(); row.classList.add("is-dragging");
    rows.forEach((item, index) => { if (index !== from) { item.classList.add("is-shifting"); item.style.translate = "0 0px"; } });
    drag = { pointer: event.pointerId, rows, row, from, to: from, tops: boxes.map(box => box.top), heights: boxes.map(box => box.height), base: seen[from]! - boxes[from]!.top, startY: event.clientY, scroll: scroller() };
    list.setPointerCapture(event.pointerId);
  });
  list.addEventListener("pointermove", event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { rows, row, from, tops, heights, base, startY, scroll } = drag;
    if (!row.isConnected) { drag = null; return; }
    const last = rows.length - 1, top = tops[from]!, height = heights[from]!;
    const offset = Math.max(tops[0]! - top, Math.min(tops[last]! + heights[last]! - top - height, base + event.clientY - startY + scroller() - scroll));
    row.style.translate = `0 ${offset}px`;
    let to = from;
    while (to < last && top + height + offset > tops[to + 1]! + heights[to + 1]! / 2) to++;
    if (to === from) while (to > 0 && top + offset < tops[to - 1]! + heights[to - 1]! / 2) to--;
    drag.to = to;
    rows.forEach((item, index) => { if (index !== from) item.style.translate = `0 ${index > from && index <= to ? -height : index < from && index >= to ? height : 0}px`; });
  });
  list.addEventListener("pointerup", event => { if (event.pointerId === drag?.pointer) finish(true); });
  list.addEventListener("pointercancel", event => { if (event.pointerId === drag?.pointer) finish(false); });
  document.addEventListener("keydown", event => { if (drag && event.key === "Escape") { event.preventDefault(); finish(false); } }, true);
}
