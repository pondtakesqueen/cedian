// An answer's Markdown as DOM (the agent pane's `.ans`): paragraphs, headings, lists, quotes,
// fenced code, tables and rules, with code, bold, italic, strikethrough and links inside them.
// Every piece of text goes in as a text node, never as HTML, so nothing the model writes runs.
// A chat's way with line ends: a single newline inside a paragraph is a line break.

/** One block of the answer, as the parser found it. */
type MdBlock =
  | { k: "p"; lines: string[] }
  | { k: "h"; level: number; text: string }
  | { k: "code"; lang: string; text: string }
  | { k: "list"; ordered: boolean; start: number; items: string[][] }
  | { k: "quote"; lines: string[] }
  | { k: "table"; head: string[]; align: ("left" | "center" | "right" | "")[]; rows: string[][] }
  | { k: "hr" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^( {0,3})([-*+])\s+(.*)$/;
const NUMBERED = /^( {0,3})(\d{1,9})[.)]\s+(.*)$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/** The answer's blocks. A fence still open at the end (an answer still streaming) runs to the end. */
export function parseBlocks(text: string): MdBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: MdBlock[] = [];
  let i = 0;
  const startsBlock = (line: string) => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || BULLET.test(line) || NUMBERED.test(line);
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1]!;
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`).test(lines[i]!)) body.push(lines[i++]!);
      i++;
      out.push({ k: "code", lang: fence[2] ?? "", text: body.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      out.push({ k: "h", level: heading[1]!.length, text: heading[2]! });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push({ k: "hr" });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i]!)) quoted.push(QUOTE.exec(lines[i++]!)![1]!);
      out.push({ k: "quote", lines: quoted });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const head = cells(line);
      const align = cells(lines[i + 1]!).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim() !== "") rows.push(cells(lines[i++]!));
      out.push({ k: "table", head, align, rows });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = !bullet;
      const items: string[][] = [];
      const marker = ordered ? NUMBERED : BULLET;
      const base = (bullet ?? numbered)![1]!.length;
      while (i < lines.length) {
        const l = lines[i]!;
        const m = marker.exec(l);
        // A marker indented past this list's own starts a list inside the item above it.
        if (m && m[1]!.length <= base + 1) {
          items.push([m[3]!]);
          i++;
          continue;
        }
        // An item's own lines: indented under it, or a lazy line straight after it.
        if (l.trim() !== "" && (/^\s{2,}/.test(l) || !startsBlock(l)) && items.length) {
          items[items.length - 1]!.push(l.replace(/^\s{2,4}/, ""));
          i++;
          continue;
        }
        // A blank line between items keeps the list going.
        if (l.trim() === "" && i + 1 < lines.length && marker.test(lines[i + 1]!)) {
          i++;
          continue;
        }
        break;
      }
      out.push({ k: "list", ordered, start: ordered ? Number(numbered![2]) : 1, items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== "" && (para.length === 0 || !startsBlock(lines[i]!))) para.push(lines[i++]!.trim());
    out.push({ k: "p", lines: para });
  }
  return out;
}

function cells(row: string): string[] {
  let r = row.trim();
  if (r.startsWith("|")) r = r.slice(1);
  if (r.endsWith("|") && !r.endsWith("\\|")) r = r.slice(0, -1);
  return r.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

/** The answer drawn: its blocks as elements, in order. */
export function markdown(doc: Document, text: string): Node[] {
  return parseBlocks(text).map((b) => block(doc, b));
}

function block(doc: Document, b: MdBlock): Node {
  switch (b.k) {
    case "p": {
      const p = doc.createElement("p");
      b.lines.forEach((line, i) => {
        if (i > 0) p.append(doc.createElement("br"));
        p.append(...inline(doc, line));
      });
      return p;
    }
    case "h": {
      // h1 and h2 in an answer read as section titles, not page titles: the pane's sizes are small.
      const h = doc.createElement(`h${Math.min(6, b.level + 2)}`);
      h.append(...inline(doc, b.text));
      return h;
    }
    case "code": {
      const pre = doc.createElement("pre");
      const code = doc.createElement("code");
      if (b.lang) code.dataset.lang = b.lang;
      code.textContent = b.text;
      // Copy, drawn as an icon so the block's text stays the code alone (find, copy thread).
      const copy = doc.createElement("button");
      copy.className = "md-copy";
      copy.type = "button";
      copy.title = "Copy code";
      copy.setAttribute("aria-label", "Copy code");
      copy.addEventListener("click", () => {
        void doc.defaultView?.navigator.clipboard?.writeText(b.text).then(() => {
          copy.classList.add("done");
          doc.defaultView?.setTimeout(() => copy.classList.remove("done"), 1200);
        }, () => {});
      });
      // Long lines wrap by default, so nothing is cut at a narrow pane's edge (UI review 2026-12-03:
      // a fade alone still hid the ends); Wrap off scrolls them, with an edge shadow for the rest.
      pre.className = "wrap";
      const wrap = doc.createElement("button");
      wrap.className = "md-wrap";
      wrap.type = "button";
      wrap.title = "Wrap lines";
      wrap.setAttribute("aria-label", "Wrap lines");
      wrap.setAttribute("aria-pressed", "true");
      wrap.addEventListener("click", () => {
        const on = pre.classList.toggle("wrap");
        wrap.setAttribute("aria-pressed", String(on));
      });
      pre.append(code, wrap, copy);
      return pre;
    }
    case "list": {
      const list = doc.createElement(b.ordered ? "ol" : "ul");
      if (b.ordered && b.start !== 1) list.setAttribute("start", String(b.start));
      for (const item of b.items) {
        const li = doc.createElement("li");
        // An item with lines of its own under it (a nested list, a code block) is drawn as an answer of its own.
        if (item.length > 1 && parseBlocks(item.join("\n")).some((x) => x.k !== "p")) li.append(...markdown(doc, item.join("\n")));
        else
          item.forEach((line, i) => {
            if (i > 0) li.append(doc.createElement("br"));
            li.append(...inline(doc, line.trim()));
          });
        list.append(li);
      }
      return list;
    }
    case "quote": {
      const q = doc.createElement("blockquote");
      q.append(...markdown(doc, b.lines.join("\n")));
      return q;
    }
    case "table": {
      const wrap = doc.createElement("div");
      wrap.className = "md-table";
      const table = doc.createElement("table");
      const thead = doc.createElement("thead");
      const tr = doc.createElement("tr");
      b.head.forEach((c, i) => {
        const th = doc.createElement("th");
        if (b.align[i]) th.style.textAlign = b.align[i]!;
        th.append(...inline(doc, c));
        tr.append(th);
      });
      thead.append(tr);
      const tbody = doc.createElement("tbody");
      for (const row of b.rows) {
        const r = doc.createElement("tr");
        b.head.forEach((_, i) => {
          const td = doc.createElement("td");
          if (b.align[i]) td.style.textAlign = b.align[i]!;
          td.append(...inline(doc, row[i] ?? ""));
          r.append(td);
        });
        tbody.append(r);
      }
      table.append(thead, tbody);
      wrap.append(table);
      return wrap;
    }
    case "hr":
      return doc.createElement("hr");
  }
}

/** Only links a browser opens without running anything. */
export function safeUrl(url: string): string | undefined {
  const u = url.trim();
  return /^(https?:|mailto:)/i.test(u) ? u : undefined;
}

const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([^*]+?)\*\*|__([^_]+?)__|~~([^~]+?)~~|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w])|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

/** A line's text with its code, emphasis and links; anything else stays as written. */
export function inline(doc: Document, text: string): Node[] {
  const out: Node[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > at) out.push(doc.createTextNode(text.slice(at, m.index)));
    at = m.index! + m[0].length;
    const [, ticks, code, bold1, bold2, strike, em1, em2, label, href, bare] = m;
    if (ticks) {
      const c = doc.createElement("code");
      c.textContent = code!.length > 2 && code!.startsWith(" ") && code!.endsWith(" ") ? code!.slice(1, -1) : code!;
      out.push(c);
    } else if (bold1 ?? bold2) out.push(wrap(doc, "strong", bold1 ?? bold2!));
    else if (strike) out.push(wrap(doc, "del", strike));
    else if (em1 ?? em2) out.push(wrap(doc, "em", em1 ?? em2!));
    else if (label) out.push(link(doc, href!, inline(doc, label)) ?? doc.createTextNode(m[0]));
    else if (bare) out.push(link(doc, bare, [doc.createTextNode(bare)])!);
  }
  if (at < text.length) out.push(doc.createTextNode(text.slice(at)));
  return out;
}

function wrap(doc: Document, tag: string, text: string): HTMLElement {
  const e = doc.createElement(tag);
  e.append(...inline(doc, text));
  return e;
}

function link(doc: Document, href: string, label: Node[]): HTMLElement | undefined {
  const url = safeUrl(href);
  if (!url) return undefined;
  const a = doc.createElement("a");
  a.href = url;
  a.title = url;
  a.append(...label);
  return a;
}
