// An own accessibility check of one page (WCAG 2.2 A and AA, the parts a machine can decide). It has two halves, so that its rules are tested without a
// browser (tests/page-check.test.ts) and the same rules also read plain server HTML (scripts/check-pages.ts):
//   collectPage   runs inside the browser and lists the page's elements: names, places, sizes and the colours that are really drawn
//   judgePage     reads that list and says what is wrong
// What no machine can decide (is the wording clear, does the order make sense, is a screen reader pleasant to use) is not claimed here.

export type PageNode = {
  /** Place of its parent in the list, or -1. */ p: number; tag: string; a: Record<string, string>;
  /** Its own words, without those of the elements inside it. */ own: string;
  /** Drawn on the screen (server HTML: not hidden, not inside something closed). */ v: boolean;
  /** Only there for screen readers. */ sr?: boolean;
  /** Left, top, width and height on the page, in CSS pixels. */ box?: [number, number, number, number];
  /** Runs inside a line of text, like a link in a sentence. */ inline?: boolean;
  /** Contrast of its words with what is behind them, its text size in pixels, and whether it is bold. null: behind it is a picture or a fade. */ ink?: { ratio: number | null; px: number; bold: boolean; front: string; back: string };
  /** After it took the focus from the keyboard: is a ring or another change drawn, and is it in plain sight. */ focus?: { ring: boolean; seen: boolean };
};
export type PageFacts = { lang: string; title: string; width: number; scrollWidth: number; wide: string[]; nodes: PageNode[] };
export type Fault = { rule: string; at: string; detail?: string };

const FIELD = new Set(["input", "select", "textarea"]), ROLE_CONTROLS = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "option", "slider", "combobox", "textbox", "searchbox", "spinbutton"]);
const NAMED_BY_WORDS = new Set(["a", "button", "summary", "label", "legend", "caption", "h1", "h2", "h3", "h4", "h5", "h6", "th", "td", "option", "span", "div", "p", "li", "strong", "em", "b", "small"]);

/** What is wrong with this page. `visual`: the list came from a browser, so places, sizes and colours are real. `phone`: measured with a finger in mind. */
export function judgePage(page: PageFacts, { visual, phone = false }: { visual: boolean; phone?: boolean }): Fault[] {
  const { nodes } = page, faults: Fault[] = [], kids: number[][] = nodes.map(() => []), byId = new Map<string, number>();
  nodes.forEach((n, i) => { if (n.p >= 0) kids[n.p].push(i); if (n.a.id && !byId.has(n.a.id)) byId.set(n.a.id, i); });
  const up = function* (i: number) { for (let at = nodes[i].p; at >= 0; at = nodes[at].p) yield at; };
  const within = (i: number, test: (n: PageNode) => boolean) => { for (const at of up(i)) if (test(nodes[at])) return true; return false; };
  const quiet = (n: PageNode) => n.a["aria-hidden"] === "true" || "hidden" in n.a;
  const hidden = (i: number) => quiet(nodes[i]) || within(i, quiet);
  const closed = (i: number) => within(i, n => n.tag === "dialog" && !("open" in n.a));
  const say = (i: number) => { const n = nodes[i], words = n.a["aria-label"] || wordsOf(i) || n.a.name || n.a.href || ""; return `${n.tag}${n.a.id ? `#${n.a.id}` : ""}${n.a.class ? `.${n.a.class.split(/\s+/)[0]}` : ""} "${words.replace(/\s+/g, " ").trim().slice(0, 50)}"`; };
  const add = (rule: string, i: number, detail?: string) => faults.push({ rule, at: say(i), ...detail ? { detail } : {} });

  /** The words inside, as they are read out: pictures by their text, nothing that is hidden from screen readers. */
  function wordsOf(i: number, all = false): string {
    const n = nodes[i];
    if (!all && quiet(n)) return "";
    if (n.tag === "img") return n.a.alt ?? "";
    return [n.a["aria-label"] && !all ? n.a["aria-label"] : [n.own, ...kids[i].map(k => wordsOf(k, all))].join(" ")].join(" ").replace(/\s+/g, " ").trim();
  }
  const pointed = (ids: string) => ids.split(/\s+/).filter(Boolean).map(id => byId.get(id)).map(i => i === undefined ? "" : wordsOf(i, true)).join(" ").trim();
  function nameOf(i: number): string {
    const n = nodes[i];
    if (n.a["aria-labelledby"]) { const by = pointed(n.a["aria-labelledby"]); if (by) return by; }
    if (n.a["aria-label"]?.trim()) return n.a["aria-label"].trim();
    if (FIELD.has(n.tag)) {
      if (n.tag === "input" && ["submit", "reset", "button"].includes(n.a.type)) return n.a.value ?? (n.a.type === "submit" ? "Submit" : "");
      const labels = nodes.flatMap((l, k) => l.tag === "label" && (l.a.for ? l.a.for === n.a.id : [...up(i)].includes(k)) ? [wordsOf(k)] : []);
      return labels.join(" ").trim() || (n.a.title ?? "").trim();
    }
    if (n.tag === "img") return n.a.alt ?? "";
    if (n.tag === "fieldset") { const legend = kids[i].find(k => nodes[k].tag === "legend"); return legend === undefined ? "" : wordsOf(legend); }
    if (n.tag === "table") { const caption = kids[i].find(k => nodes[k].tag === "caption"); return caption === undefined ? "" : wordsOf(caption); }
    if (NAMED_BY_WORDS.has(n.tag) || n.a.role) return wordsOf(i) || (n.a.title ?? "").trim() || (n.tag === "svg" ? kids[i].filter(k => nodes[k].tag === "title").map(k => nodes[k].own).join(" ") : "");
    return "";
  }
  const isControl = (n: PageNode) => n.tag === "a" ? "href" in n.a : n.tag === "button" || n.tag === "summary" || FIELD.has(n.tag) && n.a.type !== "hidden" || ROLE_CONTROLS.has(n.a.role ?? "");

  // The page itself.
  if (!page.lang) faults.push({ rule: "page-language", at: "html" });
  if (!page.title.trim()) faults.push({ rule: "page-title", at: "head" });
  const mains = nodes.flatMap((n, i) => (n.tag === "main" || n.a.role === "main") && !hidden(i) ? [i] : []);
  if (mains.length !== 1) faults.push({ rule: "one-main", at: "body", detail: `${mains.length} main parts` });
  const skip = nodes.findIndex(isControl);
  // A page without a menu has nothing to skip.
  if (nodes.some(n => n.tag === "nav" || n.a.class?.split(/\s+/).includes("skip")) && (skip < 0 || !nodes[skip].a.href?.startsWith("#") || !byId.has(nodes[skip].a.href.slice(1)))) faults.push({ rule: "skip-link", at: skip < 0 ? "body" : say(skip), detail: "The first control must jump to the page's own part" });

  // Headings, in the order they are read. What is inside a closed window or a closed group is not read.
  const headings = nodes.flatMap((n, i) => /^h[1-6]$/.test(n.tag) && !hidden(i) && !closed(i) && (n.v || n.sr) ? [i] : []);
  const tops = headings.filter(i => nodes[i].tag === "h1");
  if (tops.length !== 1) faults.push({ rule: "one-top-heading", at: "body", detail: tops.map(say).join(" and ") || "none" });
  let level = 0;
  for (const i of headings) {
    const now = Number(nodes[i].tag[1]);
    if (!nameOf(i)) add("empty-heading", i);
    if (level && now > level + 1) add("heading-level-skipped", i, `h${level} then h${now}`);
    level = now;
  }

  // The same address twice makes labels and jumps land on the wrong thing.
  const seen = new Map<string, number>();
  nodes.forEach(n => { if (n.a.id) seen.set(n.a.id, (seen.get(n.a.id) ?? 0) + 1); });
  for (const [id, times] of seen) if (times > 1) faults.push({ rule: "id-used-twice", at: `#${id}`, detail: `${times} times` });

  const landmarks = new Map<string, number[]>();
  nodes.forEach((n, i) => {
    if (hidden(i)) { if (isControl(n) && n.v && n.a.tabindex !== "-1" && !("disabled" in n.a) && within(i, x => x.a["aria-hidden"] === "true")) add("control-hidden-from-screen-readers", i); return; }
    const empty = n.tag === "dialog" && !kids[i].length; // a window that is filled when it opens
    for (const at of ["aria-labelledby", "aria-describedby"]) if (n.a[at] && !empty) for (const id of n.a[at].split(/\s+/)) if (id && !byId.has(id)) add("points-to-nothing", i, `${at} ${id}`);
    if (Number(n.a.tabindex) > 0) add("own-tab-order", i, `tabindex ${n.a.tabindex}`);
    if (n.tag === "img" && !("alt" in n.a) && n.a.role !== "presentation") add("picture-without-text", i, n.a.src);
    if (n.tag === "svg" && n.a.role === "img" && !nameOf(i)) add("picture-without-text", i);
    if (n.tag === "iframe" && !n.a.title) add("frame-without-name", i);
    if (n.tag === "label" && n.a.for && !byId.has(n.a.for)) add("label-for-nothing", i, n.a.for);
    if (n.tag === "nav" || n.a.role === "navigation") landmarks.set("nav", [...landmarks.get("nav") ?? [], i]);
    if (["dialog", "alertdialog"].includes(n.a.role ?? "") || n.tag === "dialog") if (!n.a["aria-label"] && !(n.a["aria-labelledby"] && pointed(n.a["aria-labelledby"])) && kids[i].length) add("window-without-name", i);
    if (n.tag === "li" && !within(i, x => ["ul", "ol", "menu"].includes(x.tag) || x.a.role === "list")) add("list-item-alone", i);
    if (["ul", "ol"].includes(n.tag) && !n.a.role) for (const k of kids[i]) if (!["li", "script", "template"].includes(nodes[k].tag)) add("list-holds-other-things", k);
    if (n.tag === "table" && n.a.role !== "presentation" && !(function has(at: number): boolean { return kids[at].some(k => nodes[k].tag === "th" || nodes[k].tag !== "table" && has(k)); })(i)) add("table-without-headings", i);

    if (!isControl(n)) return;
    const name = nameOf(i);
    if (!name) add(FIELD.has(n.tag) ? "field-without-label" : "control-without-name", i);
    if (within(i, x => x.tag === "a" && "href" in x.a || x.tag === "button" || x.tag === "summary" && isControl(n) && n.tag === "summary")) add("control-inside-control", i);
    // Voice control: the words on the button must be in its name.
    if ((n.a["aria-label"] || n.a["aria-labelledby"]) && ["a", "button", "summary"].includes(n.tag)) {
      const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(), words = plain((function shown(at: number): string { return quiet(nodes[at]) || nodes[at].sr ? "" : [nodes[at].own, ...kids[at].map(shown)].join(" "); })(i));
      if (words && !plain(name).includes(words)) add("name-differs-from-words", i, `shows "${words.slice(0, 40)}", is called "${name.slice(0, 40)}"`);
    }
  });
  const navs = landmarks.get("nav") ?? [], navNames = navs.map(nameOf);
  if (navs.length > 1) navs.forEach((i, k) => { if (!navNames[k]) add("menu-without-name", i); else if (navNames.indexOf(navNames[k]) !== k) add("two-menus-same-name", i, navNames[k]); });

  if (!visual) return faults;
  // From here on only a browser knows: what is drawn, where, how large and in which colours.
  if (page.scrollWidth > page.width) faults.push({ rule: "scrolls-sideways", at: page.wide[0] ?? "html", detail: `${page.scrollWidth} px wide on a ${page.width} px screen` });
  nodes.forEach((n, i) => {
    if (!n.v || n.sr) return;
    const off = "disabled" in n.a || n.a["aria-disabled"] === "true" || within(i, x => "disabled" in x.a || x.a["aria-disabled"] === "true");
    if (n.ink && n.ink.ratio !== null && !off && /[\p{L}\p{N}]/u.test(n.own || n.a.value || "x")) {
      const large = n.ink.px >= 24 || n.ink.bold && n.ink.px >= 18.66, need = large ? 3 : 4.5;
      if (n.ink.ratio < need - .005) add("weak-contrast", i, `${n.ink.ratio.toFixed(2)}, needs ${need}: ${n.ink.front} on ${n.ink.back}`);
    }
    if (!isControl(n) || hidden(i) || !n.box) return;
    if (n.focus && !off) { if (!n.focus.ring) add("focus-not-shown", i); else if (!n.focus.seen) add("focus-covered", i); }
    // A box inside its label is pressed anywhere on the label. A link inside a sentence is as high as its line.
    const label = [...up(i)].find(at => nodes[at].tag === "label") ?? nodes.findIndex(l => l.tag === "label" && !!n.a.id && l.a.for === n.a.id), box = ["checkbox", "radio"].includes(n.a.type) && label >= 0 && nodes[label].box ? nodes[label].box! : n.box;
    if (n.inline || n.a.class?.split(/\s+/).includes("skip")) return; // the skip link has its size when it is shown
    const [, , w, h] = box, least = Math.min(w, h);
    if (least < 23.5) add("target-under-24", i, `${Math.round(w)} x ${Math.round(h)} px`);
    else if (phone && box[3] < 43.5 && ((label >= 0 ? nodes[label].box?.[3] : 0) ?? 0) < 43.5 && !(n.tag === "a" && !/\bbutton\b/.test(n.a.class ?? "") && !within(i, x => x.tag === "nav"))) add("main-target-under-44", i, `${Math.round(w)} x ${Math.round(h)} px`);
  });
  return faults;
}

/** Runs inside the page (it may use nothing from this file). `focus`: also tries the keyboard focus on one control of each kind. */
export function collectPage({ focus }: { focus: boolean }): PageFacts {
  const list: PageNode[] = [], place = new Map<Element, number>(), W = window.innerWidth;
  const paint = document.createElement("canvas"); paint.width = paint.height = 1;
  const brush = paint.getContext("2d", { willReadFrequently: true })!, known = new Map<string, number[]>();
  type Colour = number[];
  const colour = (css: string): Colour => {
    let c = known.get(css);
    if (!c) { brush.clearRect(0, 0, 1, 1); brush.fillStyle = "#000"; brush.fillStyle = css; brush.fillRect(0, 0, 1, 1); const d = brush.getImageData(0, 0, 1, 1).data; c = [d[0], d[1], d[2], d[3] / 255]; known.set(css, c); }
    return c;
  };
  const over = (top: Colour, under: Colour): Colour => { const a = top[3] + under[3] * (1 - top[3]); return a === 0 ? [0, 0, 0, 0] : [0, 1, 2].map(k => (top[k] * top[3] + under[k] * under[3] * (1 - top[3])) / a).concat(a); };
  const light = (c: Colour) => { const [r, g, b] = c.slice(0, 3).map(x => { const v = x / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const hex = (c: Colour) => "#" + c.slice(0, 3).map(x => Math.round(x).toString(16).padStart(2, "0")).join("");
  const behind = new Map<Element, Colour | null>();
  /** What is drawn behind the words of this element: its own and its parents' colours laid over each other. null: a picture or a fade is among them. */
  const paper = (el: Element): Colour | null => {
    if (behind.has(el)) return behind.get(el)!;
    const s = getComputedStyle(el), own = colour(s.backgroundColor);
    let found: Colour | null;
    if (own[3] >= .999 && s.backgroundImage === "none") found = own;
    else if (s.backgroundImage !== "none" && !(el === document.body || el === document.documentElement)) found = null;
    else if (!el.parentElement) found = over(own, colour(getComputedStyle(document.documentElement).colorScheme.includes("dark") && matchMedia("(prefers-color-scheme: dark)").matches ? "#121212" : "#fff"));
    else {
      // Something that floats over the page has whatever is below it behind it; only its own colour is certain.
      const under = paper(el.parentElement);
      found = under ? over(own, under) : null;
    }
    behind.set(el, found); return found;
  };
  const strength = (el: Element) => { let o = 1; for (let at: Element | null = el; at; at = at.parentElement) o *= Number(getComputedStyle(at).opacity); return o; };
  const keep = /^(id|role|class|href|alt|for|type|name|title|value|tabindex|hidden|open|disabled|scope|src|aria-.+)$/;

  const walk = (el: Element, parent: number) => {
    const tag = el.tagName.toLowerCase();
    if (["script", "style", "template", "noscript", "link", "meta", "nextjs-portal", "next-route-announcer"].includes(tag)) return;
    const a: Record<string, string> = {};
    for (const at of el.attributes) if (keep.test(at.name)) a[at.name] = at.name === "src" ? at.value.slice(0, 60) : at.value;
    const s = getComputedStyle(el), r = el.getBoundingClientRect(), own = tag === "textarea" ? "" : [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(" ").replace(/\s+/g, " ").trim();
    const drawn = (el as HTMLElement).checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true;
    const tiny = r.width <= 1.5 && r.height <= 1.5 || s.clipPath === "inset(50%)" || s.clip === "rect(0px, 0px, 0px, 0px)" || el.closest(".sr-only") !== null;
    const node: PageNode = { p: parent, tag, a, own, v: drawn && r.width > 0 && r.height > 0, ...drawn && tiny ? { sr: true } : {}, box: [r.left + scrollX, r.top + scrollY, r.width, r.height].map(x => Math.round(x * 10) / 10) as [number, number, number, number] };
    if (s.display === "inline" && el.parentElement && !/flex|grid/.test(getComputedStyle(el.parentElement).display)) node.inline = true;
    const field = ["input", "select", "textarea"].includes(tag) && !["checkbox", "radio", "range", "color", "file", "hidden"].includes(a.type ?? "");
    if (node.v && !node.sr && (own || field && ((el as HTMLInputElement).value || a.placeholder))) {
      const back = paper(el), words = field && !(el as HTMLInputElement).value ? getComputedStyle(el, "::placeholder") : s, o = strength(el) * (words === s ? 1 : Number(words.opacity));
      const front = colour(words.webkitTextFillColor && words.webkitTextFillColor !== words.color ? words.webkitTextFillColor : words.color);
      if (front[3] === 0 || s.backgroundClip === "text") node.ink = { ratio: null, px: parseFloat(s.fontSize), bold: Number(s.fontWeight) >= 700, front: "clear", back: "" };
      else {
        const shown = back && over([front[0], front[1], front[2], front[3] * o], back), [x, y] = shown && back ? [light(shown), light(back)] : [0, 0];
        node.ink = { ratio: shown && back ? (Math.max(x, y) + .05) / (Math.min(x, y) + .05) : null, px: parseFloat(s.fontSize), bold: Number(s.fontWeight) >= 700, front: shown ? hex(shown) : "", back: back ? hex(back) : "" };
      }
    }
    list.push(node); place.set(el, list.length - 1);
    // A drawing speaks as one picture; its lines and labels are not elements to read.
    const at = list.length - 1;
    if (tag === "svg") { const t = el.querySelector(":scope > title"); if (t) list.push({ p: at, tag: "title", a: {}, own: t.textContent ?? "", v: false }); return; }
    for (const kid of el.children) walk(kid, at);
  };
  walk(document.body, -1);

  if (focus) {
    const before = document.activeElement as HTMLElement | null, y = scrollY, tried = new Set<string>();
    for (const el of document.querySelectorAll<HTMLElement>("a[href], button, summary, select, textarea, input:not([type=hidden]), [tabindex='0']")) {
      const node = list[place.get(el) ?? -1], kind = `${el.tagName} ${el.className} ${el.getAttribute("type") ?? ""} ${el.parentElement?.className ?? ""}`;
      if (!node?.v || node.sr || (el as HTMLButtonElement).disabled || el.closest("fieldset:disabled, [inert]") || tried.has(kind) || tried.size > 60) continue;
      tried.add(kind);
      const look = (e: Element) => { const s = getComputedStyle(e); return [s.outlineStyle === "none" ? "" : `${s.outlineWidth} ${s.outlineColor}`, s.boxShadow, s.borderColor, s.backgroundColor, s.textDecorationLine].join("|"); };
      // The ring may be drawn on the control or on the box around it (a field inside a rounded bar).
      const around = [el, el.parentElement!, ...el.closest("label") ? [el.closest("label")!] : []];
      // A link whose own cover (::after) fills the whole card is pressed anywhere on that card, so the card's edge is where its ring belongs.
      const cover = getComputedStyle(el, "::after");
      if (cover.content !== "none" && cover.position === "absolute" && getComputedStyle(el).position === "static" && el.offsetParent) around.push(el.offsetParent as HTMLElement);
      const rest = around.map(look);
      el.focus({ focusVisible: true } as FocusOptions);
      if (document.activeElement !== el) continue;
      const outline = getComputedStyle(el), ring = outline.outlineStyle !== "none" && parseFloat(outline.outlineWidth) > 0 && colour(outline.outlineColor)[3] > 0 || around.some((e, k) => look(e) !== rest[k]);
      const r = el.getBoundingClientRect(), points = [[.5, .5], [.1, .5], [.9, .5], [.5, .2], [.5, .8]].map(([x, y2]) => document.elementFromPoint(Math.min(W - 1, Math.max(0, r.left + r.width * x)), r.top + r.height * y2));
      node.focus = { ring, seen: points.some(hit => hit && (hit === el || el.contains(hit) || hit.contains(el) || hit.closest("label")?.contains(el) === true)) };
      el.blur();
    }
    before?.focus?.({ preventScroll: true }); scrollTo(0, y);
  }

  const wide = document.documentElement.scrollWidth > W ? [...document.body.querySelectorAll("*")].filter(el => {
    const r = el.getBoundingClientRect();
    if (r.right <= W + 1 || r.width === 0) return false;
    for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) if (getComputedStyle(at).overflowX !== "visible" || at.getBoundingClientRect().right > W + 1) return false;
    return true;
  }).slice(0, 5).map(el => `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${(el.textContent ?? "").trim().slice(0, 40)}" to ${Math.round(el.getBoundingClientRect().right)} px`) : [];
  return { lang: document.documentElement.lang, title: document.title, width: W, scrollWidth: document.documentElement.scrollWidth, wide, nodes: list };
}

/** Runs inside the page while the device asks for high contrast: everything on the screen that is chosen (a day, a tab, the current page, a ticked box) is
 * looked at as it is and as it would be without being chosen. Said are those that look the same but for the weight of their letters, and small marks nobody can see. */
export function unseenInHighContrast(): string[] {
  const look = (el: Element) => [el, ...el.querySelectorAll("*")].map(e => { const s = getComputedStyle(e);
    return [s.backgroundColor, s.borderTopColor, s.borderTopWidth, s.outlineStyle === "none" ? "" : `${s.outlineColor} ${s.outlineWidth}`, s.color].join(" "); }).join("|");
  const shown = (el: Element) => el.checkVisibility() && el.getBoundingClientRect().width > 2, name = (el: Element) => (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40), found: string[] = [];
  document.documentElement.append(Object.assign(document.createElement("style"), { textContent: "* { transition: none !important; }" }));
  for (const state of ["aria-current", "aria-pressed", "aria-selected", "data-current"])
    for (const el of document.querySelectorAll(`[${state}]:not([${state}="false"])`)) {
      if (!shown(el)) continue;
      const was = el.getAttribute(state)!, chosen = look(el);
      if (state === "aria-current") el.removeAttribute(state); else el.setAttribute(state, "false");
      if (look(el) === chosen && !(state === "data-current" && el.querySelector("[aria-current]"))) found.push(`chosen looks like not chosen: "${name(el)}" (${state})`);
      el.setAttribute(state, was);
    }
  for (const box of document.querySelectorAll<HTMLInputElement>("label input:checked")) {
    const label = box.closest("label")!;
    if (!shown(label) || Number(getComputedStyle(box).opacity) > 0 && box.getBoundingClientRect().width > 8 && getComputedStyle(box).clipPath === "none") continue; // the box itself shows its tick
    const chosen = look(label.parentElement!);
    box.checked = false;
    if (look(label.parentElement!) === chosen) found.push(`ticked looks like not ticked: "${name(label)}"`);
    box.checked = true;
  }
  // Marks without a word of their own: the dots of "More", the count under a day, the page's tile.
  const clear = /^rgba\(.*, 0\)$/;  // black itself is rgb(0, 0, 0)
  for (const [css, what, pseudo] of [[".nx-more-dots b", "the dots of More"], ["i[data-count]:not([data-count='0'])", "the mark under a day"], [".app-main .hero", "the page's tile", "::before"]])
    for (const el of document.querySelectorAll(css)) {
      if (!shown(el)) continue;
      let at: Element | null = pseudo ? el : el.parentElement, paper = "rgba(0, 0, 0, 0)";
      for (; at && clear.test(paper); at = at.parentElement) paper = getComputedStyle(at).backgroundColor;
      const mark = getComputedStyle(el, pseudo).backgroundColor;
      if (clear.test(mark) || mark === paper) { found.push(`cannot be seen: ${what}`); break; }
    }
  return found;
}
