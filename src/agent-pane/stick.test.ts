// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { anchorOf, watchLogResize } from "./stick";

/** A log whose heights the test sets, and a ResizeObserver the test fires. */
function setup() {
  const root = document.createElement("div");
  const dock = document.createElement("div");
  const log = document.createElement("div");
  const box = { scrollHeight: 1000, clientHeight: 400, dock: 120 };
  Object.defineProperty(log, "scrollHeight", { get: () => box.scrollHeight });
  Object.defineProperty(log, "clientHeight", { get: () => box.clientHeight });
  Object.defineProperty(dock, "offsetHeight", { get: () => box.dock });
  const callbacks = new Map<Element, () => void>();
  class Observer {
    private observed?: Element;
    constructor(private readonly callback: () => void) {}
    observe(el: Element) {
      this.observed = el;
      callbacks.set(el, this.callback);
    }
    disconnect() {
      if (this.observed) callbacks.delete(this.observed);
    }
  }
  const stop = watchLogResize(root, log, dock, Observer as unknown as typeof ResizeObserver);
  const scrollTo = (top: number) => {
    log.scrollTop = top;
    log.dispatchEvent(new Event("scroll"));
  };
  return { root, log, box, resize: () => callbacks.get(log)?.(), resizeDock: () => callbacks.get(dock)?.(), stop, scrollTo };
}

describe("watchLogResize", () => {
  it("keeps a log at its bottom when a resize rewraps its text", () => {
    const { log, box, resize, scrollTo } = setup();
    scrollTo(600);
    // Narrower: the same messages wrap onto more lines.
    box.scrollHeight = 1199;
    resize();
    expect(log.scrollTop).toBe(1199);
  });

  it("leaves a log the person scrolled up where it is", () => {
    const { log, box, resize, scrollTo } = setup();
    scrollTo(100);
    box.scrollHeight = 1199;
    resize();
    expect(log.scrollTop).toBe(100);
  });

  it("counts a log within 40 px of its end as at the bottom, as a redraw does", () => {
    const { log, box, resize, scrollTo } = setup();
    scrollTo(570);
    box.scrollHeight = 1100;
    resize();
    expect(log.scrollTop).toBe(1100);
  });

  it("stops following once disposed", () => {
    const { log, box, resize, scrollTo, stop } = setup();
    scrollTo(600);
    stop();
    box.scrollHeight = 1300;
    resize();
    expect(log.scrollTop).toBe(600);
  });

  it("does nothing where there is no ResizeObserver", () => {
    const log = document.createElement("div");
    expect(() => watchLogResize(log, log, log, undefined)()).not.toThrow();
  });
});

describe("watchLogResize under the dock", () => {
  it("gives the log room for the dock, so its last message ends above it", () => {
    const { root, resizeDock } = setup();
    resizeDock();
    expect(root.style.getPropertyValue("--dock-h")).toBe("120px");
  });

  it("keeps a log at its end there as the dock grows", () => {
    const { log, box, resizeDock } = setup();
    log.scrollTop = 600;
    log.dispatchEvent(new Event("scroll"));
    box.dock = 200;
    box.scrollHeight = 1080;
    resizeDock();
    expect(log.scrollTop).toBe(1080);
  });

  it("leaves a log the person scrolled up where it is", () => {
    const { log, box, resizeDock } = setup();
    log.scrollTop = 100;
    log.dispatchEvent(new Event("scroll"));
    box.dock = 200;
    resizeDock();
    expect(log.scrollTop).toBe(100);
  });

  it("keeps the two measurements distinct while the log is hidden", () => {
    const { log, box, resize, resizeDock, scrollTo } = setup();
    scrollTo(600);
    box.clientHeight = 0;
    scrollTo(0);
    resize();
    resizeDock();
    expect(log.scrollTop).toBe(0);
    box.clientHeight = 400;
    resize();
    expect(log.scrollTop).toBe(1000);
  });

  it("stops observing the dock when disposed", () => {
    const { root, box, stop, resizeDock } = setup();
    resizeDock();
    expect(root.style.getPropertyValue("--dock-h")).toBe("120px");
    stop();
    box.dock = 200;
    resizeDock();
    expect(root.style.getPropertyValue("--dock-h")).toBe("120px");
  });
});

describe("watchLogResize keeps the reading place", () => {
  it("brings a log back where it was when it comes back from hidden at its top", () => {
    const { log, box, resize, scrollTo } = setup();
    scrollTo(300);
    // Hidden: no size, and the browser drops the scroll.
    box.clientHeight = 0;
    log.scrollTop = 0;
    resize();
    box.clientHeight = 400;
    resize();
    expect(log.scrollTop).toBe(300);
  });
});

describe("anchorOf", () => {
  it("anchors a long answer by its paragraph at the log's top edge", () => {
    const log = document.createElement("div");
    log.innerHTML = `<div class="conv"><div class="col"><div class="ubub">ask</div><div class="ans"><p id="a">one</p><p id="b">two</p><p id="c">three</p></div></div></div>`;
    document.body.append(log);
    const at = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON() {} }) as DOMRect;
    const place = (el: Element, top: number, bottom: number) => (el.getBoundingClientRect = () => at(top, bottom));
    place(log, 100, 500);
    place(log.querySelector(".ubub")!, -300, -200);
    place(log.querySelector(".ans")!, -180, 900);
    place(log.querySelector("#a")!, -180, 60);
    place(log.querySelector("#b")!, 70, 300);
    place(log.querySelector("#c")!, 310, 900);
    expect(anchorOf(log)?.id).toBe("b");
  });
});
