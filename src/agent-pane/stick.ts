/** Within this of the end counts as at the bottom, as `renderLog`'s redraw has it. */
export const NEAR_BOTTOM = 40;

/**
 * Keeps the reading place as the log rewraps and gives it bottom padding as the dock grows.
 * Returns what stops both observations. Without a ResizeObserver it does nothing.
 */
export function watchLogResize(root: HTMLElement, log: HTMLElement, dock: HTMLElement, Observer: typeof ResizeObserver | undefined = globalThis.ResizeObserver): () => void {
  if (!Observer) return () => {};
  let atBottom = true;
  // The dock uses the current gap even if a hidden or resized log can't update its reading anchor.
  let dockAtBottom = true;
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < NEAR_BOTTOM;
  /** Where the person was reading: the scroll, and the message at the log's top with its offset. */
  let kept: { top: number; anchor?: Element; offset: number; width: number; height: number } | undefined;
  /** When the person last touched the log: a scroll without input is the browser's. */
  let touched = 0;
  const touch = () => (touched = Date.now());
  const restore = () => {
    if (!kept) return;
    // An anchor no longer in the log means other content (another thread): nothing to keep.
    if (kept.anchor) {
      if (kept.anchor.isConnected && log.contains(kept.anchor)) log.scrollTop += top(kept.anchor) - top(log) - kept.offset;
    } else log.scrollTop = kept.top;
  };
  const rememberLogScroll = () => {
    // Hidden (no size), or a size change the observer has not seen yet: the browser moved the
    // scroll, not the person.
    if (log.clientHeight === 0) return;
    if (kept && (log.clientWidth !== kept.width || log.clientHeight !== kept.height)) return;
    // Back at the top in one step with no wheel, key or press: the log was taken out of the
    // page and put back (the editor area relaid out as a file opened), which drops its scroll.
    if (kept?.anchor?.isConnected && !atBottom && log.scrollTop === 0 && kept.top > log.clientHeight && Date.now() - touched > 400) {
      restore();
      return;
    }
    atBottom = nearBottom();
    const anchor = atBottom ? undefined : anchorOf(log);
    kept = { top: log.scrollTop, anchor, offset: anchor ? top(anchor) - top(log) : 0, width: log.clientWidth, height: log.clientHeight };
  };
  const onScroll = () => {
    rememberLogScroll();
    dockAtBottom = nearBottom();
  };
  log.addEventListener("scroll", onScroll, { passive: true });
  for (const type of ["wheel", "keydown", "pointerdown", "touchstart"]) log.addEventListener(type, touch, { passive: true });
  const logObserver = new Observer(() => {
    if (log.clientHeight === 0) return;
    if (atBottom) log.scrollTop = log.scrollHeight;
    else restore();
    if (kept) kept = { ...kept, top: log.scrollTop, width: log.clientWidth, height: log.clientHeight };
  });
  logObserver.observe(log);
  // Register after the log observer so a delivery involving both keeps its existing order.
  const dockObserver = new Observer(() => {
    root.style.setProperty("--dock-h", `${dock.offsetHeight}px`);
    if (dockAtBottom) log.scrollTop = log.scrollHeight;
  });
  dockObserver.observe(dock);
  return () => {
    logObserver.disconnect();
    dockObserver.disconnect();
    log.removeEventListener("scroll", onScroll);
    for (const type of ["wheel", "keydown", "pointerdown", "touchstart"]) log.removeEventListener(type, touch);
  };
}

const top = (node: Element): number => node.getBoundingClientRect().top;

/**
 * The message at the log's top edge: the first item (a child of the column, or of one of its
 * history batches) whose bottom is below that edge. A walk over the column's children and one
 * batch's 64 at most, so it stays cheap on a 10k-block thread.
 */
export function anchorOf(log: HTMLElement): Element | undefined {
  const edge = top(log);
  const col = log.querySelector(".col");
  if (!col) return undefined;
  const below = (node: Element) => node.getBoundingClientRect().bottom > edge + 1;
  for (const child of col.children) {
    if (!below(child)) continue;
    if (!child.classList.contains("history-batch")) return within(child);
    for (const item of child.children) if (below(item)) return within(item);
    return child;
  }
  return undefined;

  /** An item taller than the screen (a long answer) is anchored by its paragraph at the edge: its own top moves little as it rewraps, the text under the edge a lot. */
  function within(node: Element): Element {
    for (let depth = 0; depth < 3 && node.getBoundingClientRect().top < edge; depth++) {
      const inner = [...node.children].find(below);
      if (!inner) break;
      node = inner;
    }
    return node;
  }
}
