// @vitest-environment happy-dom
// An answer's Markdown as the pane draws it: as elements, with every piece of text as text.
import { describe, expect, it } from "vitest";
import { markdown, safeUrl } from "./markdown";

const draw = (text: string) => {
  const box = document.createElement("div");
  box.append(...markdown(document, text));
  return box;
};

describe("answer markdown", () => {
  it("draws headings, paragraphs with line breaks, and inline code, bold, italic and strikethrough", () => {
    const box = draw("## Fixed\n\nThe **sum** was *off* by `1`.\nNow ~~wrong~~ right.");
    expect(box.querySelector("h4")?.textContent).toBe("Fixed");
    const p = box.querySelector("p")!;
    expect(p.querySelector("strong")?.textContent).toBe("sum");
    expect(p.querySelector("em")?.textContent).toBe("off");
    expect(p.querySelector("code")?.textContent).toBe("1");
    expect(p.querySelector("del")?.textContent).toBe("wrong");
    expect(p.querySelectorAll("br")).toHaveLength(1);
    expect(box.textContent).toBe("FixedThe sum was off by 1.Now wrong right.");
  });

  it("keeps a fenced block's text as written, and runs an unclosed fence to the end as it streams", () => {
    const box = draw("Run:\n\n```ts\nconst a = 1 < 2 && **b**;\n```\nDone.");
    expect(box.querySelector("pre code")?.textContent).toBe("const a = 1 < 2 && **b**;");
    expect((box.querySelector("pre code") as HTMLElement).dataset.lang).toBe("ts");
    expect(box.querySelector("p:last-child")?.textContent).toBe("Done.");
    expect(draw("```\nhalf way").querySelector("pre code")?.textContent).toBe("half way");
  });

  it("wraps a code block's long lines by default, and scrolls them on request", () => {
    const pre = draw("```\n" + "x".repeat(400) + "\n```").querySelector("pre") as HTMLElement;
    const wrap = pre.querySelector<HTMLButtonElement>(".md-wrap");
    expect(pre.classList.contains("wrap")).toBe(true);
    expect(wrap?.getAttribute("aria-pressed")).toBe("true");
    wrap?.click();
    expect(pre.classList.contains("wrap")).toBe(false);
    expect(wrap?.getAttribute("aria-pressed")).toBe("false");
    wrap?.click();
    expect(pre.classList.contains("wrap")).toBe(true);
  });

  it("draws bullet and numbered lists, items carried over lines, and a nested list", () => {
    const box = draw("- one\n- two\n  still two\n- three\n  - inner\n\n3. c\n4. d");
    const ul = box.querySelector("ul")!;
    expect([...ul.children].map((li) => li.textContent)).toEqual(["one", "twostill two", "threeinner"]);
    expect(ul.querySelector("li ul li")?.textContent).toBe("inner");
    expect(box.querySelector("ol")?.getAttribute("start")).toBe("3");
    expect(box.querySelectorAll("ol li")).toHaveLength(2);
  });

  it("draws tables with their alignment, quotes and rules", () => {
    const box = draw("| File | Lines |\n| --- | ---: |\n| a.ts | 12 |\n| b.ts | 3 |\n\n> note\n\n---");
    expect([...box.querySelectorAll("th")].map((c) => c.textContent)).toEqual(["File", "Lines"]);
    expect(box.querySelectorAll("tbody tr")).toHaveLength(2);
    expect((box.querySelector("tbody td:last-child") as HTMLElement).style.textAlign).toBe("right");
    expect(box.querySelector("blockquote p")?.textContent).toBe("note");
    expect(box.querySelector("hr")).not.toBeNull();
  });

  it("makes links of http, https and mail addresses only, and never writes HTML", () => {
    const box = draw("See [the PR](https://github.com/o/r/pull/1), https://example.com/a. and [x](javascript:alert(1)) <img src=x onerror=alert(1)>");
    const links = [...box.querySelectorAll("a")];
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["https://github.com/o/r/pull/1", "https://example.com/a"]);
    expect(box.querySelector("img")).toBeNull();
    expect(box.textContent).toContain("[x](javascript:alert(1))");
    expect(box.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(safeUrl("JAVASCRIPT:x")).toBeUndefined();
    expect(safeUrl("mailto:a@b.c")).toBe("mailto:a@b.c");
  });

  it("leaves snake_case words and lone stars alone", () => {
    const box = draw("call read_thread_file and 2 * 3 * 4");
    expect(box.querySelector("em")).toBeNull();
    expect(box.textContent).toBe("call read_thread_file and 2 * 3 * 4");
  });
});
