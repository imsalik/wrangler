// The Files view: the repo's tree and search, open files as tabs, Markdown and pictures rendered, and code in a real
// editor with its changes since HEAD (or the branch's base) colored as you type.
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Editor, EditorState, ScrollHandle, TextView } from "gpui-base";
import { exec, readTextFile, settings, theme, window, writeTextFile } from "herdr";
import { Composer } from "./composer.js";
import { lineDiff, tokensOf } from "./diff.js";
import { breaks, wrap } from "./highlight.js";
import { Watch, hash, keep, load, location, openChange, read, stateOf, store, stored, textAt, pictures, pin } from "./repo.js";
import { ICON, OWN, Rows, base, dragging, empty, fileIcon, folder, hitsIn, letter, ink, lit, mono, painted, plural, segments, side, helpSheet, elsewhere, zoomButton, syntax, tone, tool } from "./ui.js";
import { colsOf, covers, lineEnd, lineStart, motion, placeAt, wordAt } from "./vim.js";

const LINE = 20, FONT = 12.5, GUTTER = 58, PAD = 6, ROW = 26, TALL = 20000;
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i, MARKDOWN = /\.(md|mdx|markdown)$/i;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", pyi: "py", yml: "yaml", toml: "yaml", jsonc: "json", svelte: "html", vue: "html", mdx: "md", markdown: "md", zsh: "bash", sh: "bash", fish: "bash" };
const linesIn = (text) => { let n = 1; for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) n++; return n; };
const lineAt = (text, at) => { let n = 0; for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) n++; return n; };
const startOf = (text, line) => { let at = 0; while (line-- > 0) { const i = text.indexOf("\n", at); if (i < 0) return text.length; at = i + 1; } return at; };

const HELP = [
  ["Move", [["h j k l", "cursor, with counts"], ["w b e", "words"], ["0 ^ $", "in the line"], ["{ }", "paragraphs"], ["gg ⇧G", "top, bottom, 12⇧G a line"], ["ctrl-d ctrl-u", "half a page"], ["zz", "center the line"], ["/", "find, then n ⇧N"]]],
  ["Select and comment", [["v ⇧V", "select letters, lines"], ["y yy", "copy the selection, line"], ["c", "comment"], ["⇧C", "pending comments"], ["s", "send them to the agent"]]],
  ["Changes and editing", [["n p", "next, previous change"], ["o", "what it was"], ["r", "put that back"], ["d", "its diff"], ["i", "edit, esc stops"], ["⌘S", "save"]]],
  ["Files", [["t ⇧B", "open, close the tree"], ["tab", "between tree and code"], ["j k h l", "in the tree, ↵ opens"], ["space", "in the tree: look, stay"], ["[ ]", "tabs"], ["x", "close the tab"], ["m", "rendered or source"], ["⇧W f", "wrap, full screen"], ["⇧Y", "copy the path"], ["q", "close the panel"]]],
];

export class Files {
  constructor(cx, host) {
    this.host = host;
    this.handle = cx.focus_handle(); this.treeHandle = cx.focus_handle();
    this.rows = new Rows("review-code"); this.doc = new Rows("review-doc"); this.tree = new Rows("review-files");
    this.wrap = stored("codeWrap", false); this.open = stored("filesSide", null); this.sideW = stored("filesSideWidth", 230); this.width = 500;
    this.modes = stored("modes", {}); this.saved = stored("tabs", {}); this.drafts = stored("drafts", {});
    this.roots = new Map(); this.query = ""; this.hits = null;
    this.strip = ScrollHandle.new();
    this.composer = new Composer((cx) => { this.unselect(cx); this.handle.focus(); });
    this.watch = new Watch((paths, cx) => { this.dirty = true; this.seen = null; this.tick(cx); });
    cx.timer.every(500, (cx) => this.tick(cx));
    cx.timer.every(80, (cx) => this.caret(cx));
  }

  command(name, cx) {
    const [what, ...rest] = name.split(":"), arg = rest.join(":");
    if (what === "key") { const e = { keystroke: arg, key: arg.split("-").pop(), key_char: arg.length === 1 ? arg : undefined, modifiers: {} }; if (this.composer.on) this.composer.typing = true; if (!(this.treeOn() && this.treeKey(e, cx))) this.keyDown(e, cx); }
    else if (what === "type") { if (this.seek?.typing) { this.seek.q = arg; this.findAgain(cx, 0); } else if (this.composer.on) this.composer.input.set_value(arg); else if (this.finding) this.search(arg, cx); else if (this.file?.edit) this.file.editor.replace(arg); }
    else if (what === "line") this.toLine(+arg - 1, cx);
  }

  keyboard() { return this.handle.is_focused() || this.treeHandle.is_focused() || this.composer.typing || Boolean(this.file?.focused || this.inside); }
  /** Which part of the view has the keyboard, for focus() to give it back to. */
  holder() { return this.composer.typing ? "composer" : this.file?.focused ? "editor" : this.treeHandle.is_focused() ? "tree" : null; }
  focus(part) {
    const f = this.file;
    if (part === "composer" && this.composer.on) this.composer.input.focus();
    else if (part === "editor" && f?.editor && f.mode === "code") f.editor.focus();
    else if (!this.tab || (part === "tree" && this.sideShown())) this.treeHandle.focus(); else this.handle.focus();
  }

  // ---- where: a repo's tree, tabs and changes

  get spec() { return this.host.spec ?? { kind: "work" }; }
  get top() { return this.at?.cwd ? store.tops.get(`${this.at.on ?? ""}|${this.at.cwd}`) ?? this.at.cwd : null; }
  get root() {
    const key = `${this.at?.on ?? ""}|${this.top}`;
    let r = this.roots.get(key);
    if (!r) this.roots.set(key, (r = { key, dirs: new Map(), open: new Set(), ver: 0, tabs: (this.saved[key]?.tabs ?? []).map((path) => ({ path, top: path[0] === "/" ? null : this.top, on: this.at.on, pinned: true })), active: this.saved[key]?.active ?? null, files: new Map() }));
    return r;
  }
  get tab() { const r = this.root; return r.tabs.find((x) => x.path === r.active) ?? null; }
  get file() { const tab = this.tab; return tab ? this.root.files.get(tab.path) ?? null : null; }

  follow(cx) {
    const at = location(this.host.tab);
    if (this.at) Object.assign(this.at, { home: at.home, key: at.key });
    if (at.cwd !== this.at?.cwd || at.on !== this.at?.on) { this.at = at; this.watch.set(null, cx); this.query = ""; this.hits = null; this.finding = false; if (at.cwd) this.refresh(cx); }
    const want = store.open;
    if (want?.tab === this.host.tab) { store.open = null; cx.spawn(async (cx) => this.openPath(want.path, want.line, cx)); }
    const s = this.state = stateOf(at, this.spec);
    if (this.colored !== `${s.key}|${s.ver}|${s.since}`) { this.colored = `${s.key}|${s.ver}|${s.since}`; this.marks = null; if (this.file && s.loaded) this.rebase(this.file, cx); }
    const tab = this.tab;
    if (tab && !this.root.files.has(tab.path)) this.readFile(tab, cx);
    return s;
  }

  tick(cx) {
    if (!this.host.shows(this)) { this.away = true; return; }
    if ([this.rows, this.doc, this.tree].some((r) => r.moved())) cx.notify();
    const now = Date.now(), s = this.state;
    for (const r of this.roots.values()) for (const f of r.files.values()) if (f.draftAt && now >= f.draftAt) { f.draftAt = 0; this.draft(f); }
    if (!s || this.reading) return;
    if (this.away || (this.dirty && now >= (this.done ?? 0) + Math.max(500, 5 * (s.took + s.freshTook))) || now >= (this.done ?? 0) + 20000) { this.away = false; this.refresh(cx); }
    // The open file follows the disk sooner than the git marks do.
    if (this.file && (!this.seen || now - this.seen > 10000)) { this.seen = now; this.follow1(this.file, cx); }
  }

  refresh(cx) {
    const at = this.at;
    this.dirty = false; this.reading = true;
    cx.spawn(async (cx) => {
      try {
        await load(at, this.spec, { drawn: () => cx.notify() });
        if (at !== this.at) return;
        if (!at.on) this.watch.set(this.top, cx);
        await this.list(["", ...this.root.open], cx);
      } catch (e) { this.error = String(e?.message ?? e); } finally { this.reading = false; this.done = Date.now(); cx.notify(); }
    });
  }

  async list(dirs, cx) {
    const root = this.root, r = await read({ cwd: this.top, on: this.at.on }, "dirs", ...dirs);
    if (r.raw === root.raw) return;
    if (dirs.length > 1 || dirs[0] === "") root.raw = r.raw;
    for (const [dir, more, ...items] of r.dir ?? []) root.dirs.set(dir, { more: Boolean(more), items: items.filter(Boolean).map((x) => ({ dir: x[0] === "d", ignored: x[1] === "i", name: x.slice(2) })) });
    root.ver++; cx.notify();
  }

  toggle(dir, cx, to = !this.root.open.has(dir)) {
    const root = this.root;
    if (to) root.open.add(dir); else root.open.delete(dir);
    root.ver++; cx.notify();
    if (to && !root.dirs.has(dir)) cx.spawn(async (cx) => { await this.list([dir], cx).catch(() => {}); });
  }

  /** Opens the folders above a file and scrolls the tree to it. */
  reveal(path, cx) {
    const root = this.root, need = [], parts = path.split("/");
    for (let i = 1; i < parts.length; i++) { const dir = parts.slice(0, i).join("/"); if (!root.dirs.has(dir)) need.push(dir); root.open.add(dir); }
    root.ver++; this.showing = path; cx.notify();
    if (need.length) cx.spawn(async (cx) => { await this.list(need, cx).catch(() => {}); this.showing = path; cx.notify(); });
  }

  // ---- opening files

  /** abs: anywhere; inside the repo it opens under its path there. A quick look reuses the unpinned tab. */
  openPath(abs, line, cx, pinned = false) {
    const top = this.top, inside = top && abs.startsWith(top + "/");
    this.openTab({ path: inside ? abs.slice(top.length + 1) : abs, top: inside ? top : null, on: this.at.on }, line, cx, pinned);
  }
  openTab(tab, line, cx, pinned = false) {
    const root = this.root;
    let now = root.tabs.find((x) => x.path === tab.path);
    if (!now) {
      now = { ...tab, pinned };
      const loose = root.tabs.findIndex((x) => !x.pinned && !root.files.get(x.path)?.dirty);
      if (loose >= 0) { this.forget(root, root.tabs[loose].path); root.tabs[loose] = now; } else root.tabs.push(now);
    }
    if (pinned) now.pinned = true;
    this.leave(); root.active = now.path; this.store(); this.strip.scroll_to_item(root.tabs.indexOf(now));
    if (line) now.line = line;
    if (now.top) this.reveal(now.path, cx);
    if (root.files.has(now.path)) { this.enter(cx); this.follow1(root.files.get(now.path), cx); }
    this.over = false;
    this.handle.focus(); cx.notify();
  }
  leave() { const f = this.file; this.seek = null; if (f) { f.y = this.rows.offset; f.docY = this.doc.offset; } this.peek = null; if (this.composer.on) this.composer.on = null; }
  /** Takes the keyboard back from an editor about to go: one no longer drawn never says it lost it. */
  leave() { let had = false; for (const f of this.root?.files.values() ?? []) if (f.focused) { f.focused = false; had = true; } if (had) this.handle.focus(); }
  /** Puts the file back where it was read last, or at the line asked for. */
  enter(cx) {
    const f = this.file, tab = this.tab;
    this.leave();
    if (!f) return;
    if (tab.line) { const line = tab.line - 1; tab.line = null; if (f.kind === "markdown") f.mode = "code"; this.landing = { line }; } else this.landing = { y: f.y ?? 0, docY: f.docY ?? 0 };
    cx.notify();
  }
  land(f, go, cx) {
    if (this.file !== f) return;
    this.last = null; const g = this.grid(f); if (g) this.rows.total = g.end + 400;
    if (go.line !== undefined) this.toLine(go.line, cx); else { this.flash = null; this.rows.to(go.y, 1, "top", 0); this.doc.to(go.docY, 1, "top"); this.put(f, f.vim ?? { at: 0 }, cx, false); }
    cx.notify();
  }
  close(path, cx) {
    const root = this.root, i = root.tabs.findIndex((x) => x.path === path), f = root.files.get(path);
    if (i < 0) return;
    if (f?.dirty && this.sure !== path) { this.sure = path; root.active = path; cx.notify(); return; }
    this.sure = null; this.leave(); if (f) { f.dirty = false; this.draft(f); } this.forget(root, path); root.tabs.splice(i, 1);
    if (root.active === path) { root.active = (root.tabs[i] ?? root.tabs[i - 1])?.path ?? null; if (root.active) this.enter(cx); else this.treeHandle.focus(); }
    this.store(); cx.notify();
  }
  forget(root, path) { root.files.get(path)?.editor?.release(); root.files.delete(path); }
  store() { const r = this.root; this.saved[r.key] = { tabs: r.tabs.filter((x) => x.pinned || x.path === r.active).map((x) => x.path).slice(-12), active: r.active }; keep("tabs", this.saved); }
  step(by, cx) { const r = this.root, i = r.tabs.findIndex((x) => x.path === r.active), next = r.tabs[(i + by + r.tabs.length) % r.tabs.length]; if (next) this.openTab(next, null, cx); }

  abs(f) { return f.path[0] === "/" ? f.path : `${f.top}/${f.path}`; }

  readFile(tab, cx) {
    const root = this.root, kind = PICTURE.test(tab.path) ? "picture" : MARKDOWN.test(tab.path) ? "markdown" : "code";
    const f = { path: tab.path, top: tab.top, on: tab.on, kind, mode: kind === "code" ? "code" : this.modes[kind] ?? "view", disk: null, base: undefined, blocks: [], lines: 0, ver: 0 };
    root.files.set(tab.path, f);
    if (kind === "picture" && !/\.svg$/i.test(tab.path)) { f.ready = true; return; }
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(this.abs(f), { on: f.on });
        if (text === null) f.error = "This file isn't there any more";
        else if (text.includes("\0")) f.error = "Binary file";
        else {
          const draft = f.on ? null : this.drafts[this.abs(f)];
          f.disk = text; f.edit = Boolean(draft) && draft.text !== text;
          this.fill(f, f.edit ? draft.text : text); f.ready = true;
          if (f.edit) { f.dirty = true; f.mode = "code"; if (draft.disk !== hash(text)) f.theirs = text; }
          await this.rebase(f, cx);
        }
      } catch { f.error = "Not shown: it's binary or over 1 MB"; }
      if (this.file === f) this.enter(cx);
      cx.notify();
    });
  }

  /** Where the lines are: rows { y, h, cuts }. Null when only the editor knows (wrapped text being edited, or huge).
   *  Wrapped text being read is drawn here and not by the editor, which shows its cursor only with the keyboard. */
  grid(f) {
    if (!f.editor || (!f.asTall && (f.edit || f.lines > TALL))) return null;
    const cols = f.asTall ? 0 : Math.max(16, Math.floor((this.rows.across - GUTTER - PAD - 14) / (this.char ?? 7.5))), g = f.grid;
    if (g && g.cols === cols && (cols ? g.of === f.text : g.rows.length === f.lines)) return g;
    let y = 6;
    const line = (text) => {
      const more = cols ? colsOf(text, f.tab) - text.length : 0, cuts = cols && text.length + more > cols ? breaks(text, more < cols / 2 ? cols - more : Math.floor(cols * text.length / (text.length + more))) : [];
      const row = { y, h: (cuts.length + 1) * LINE, cuts, text, kind: " " }; y += row.h; return row;
    };
    const rows = cols ? f.text.split("\n").map(line) : Array.from({ length: f.lines }, () => line(""));
    return (f.grid = { of: f.text, cols, rows, end: y, was: g?.cols && cols ? g : null });
  }
  /** Scrolls to a place in the text. */
  show(f, at, where = "near") {
    const g = this.grid(f);
    if (!g) return;
    const r = g.rows[Math.min(lineAt(f.text, at), g.rows.length - 1)], col = at - lineStart(f.text, at);
    this.rows.to(r.y + r.cuts.filter((c) => c <= col).length * LINE, LINE, where, g.cols ? null : this.xOf(f, at));
  }

  tall(f) { return !(this.wrap || f.kind === "markdown") && f.lines <= TALL; }

  /** Unsaved text outlives a reload or a quit. */
  draft(f) {
    const key = this.abs(f);
    if (f.dirty) this.drafts[key] = { text: f.text, disk: hash(f.theirs ?? f.disk ?? "") }; else if (this.drafts[key]) delete this.drafts[key]; else return;
    keep("drafts", this.drafts);
  }

  /** (Re)builds the editor with a text, keeping the selection. */
  fill(f, text, range = null) {
    f.editor?.release();
    f.lines = linesIn(text); f.text = text;
    const ext = base(f.path).split(".").pop().toLowerCase(), indent = /^(\t|  +)\S/m.exec(text)?.[1] ?? "  ", tall = this.tall(f);
    f.asTall = tall; f.tab = indent === "\t" ? 4 : Math.min(8, indent.length);
    f.editor = EditorState.new({ language: LANG[ext] ?? ext, value: text, readonly: !f.edit, line_numbers: !tall, folding: !tall, soft_wrap: !tall, tab_size: indent === "\t" ? 4 : Math.min(8, indent.length), hard_tabs: indent === "\t", font_family: mono(), font_size: FONT, syntax: syntax(theme()) });
    if (range) f.editor.set_selected_range(range);
    f.editor.on("change", (_e, cx) => this.changed(f, cx));
    f.editor.on("focus", (_e, cx) => { f.focused = true; cx.notify(); });
    f.editor.on("blur", (_e, cx) => { f.focused = false; cx.notify(); });
  }

  changed(f, cx) {
    const text = f.editor.value();
    if (text === f.text) return;
    f.text = text; f.lines = linesIn(text); f.dirty = text !== f.disk; this.peek = null;
    const tab = this.root.tabs.find((x) => x.path === f.path);
    if (f.dirty && tab && !tab.pinned) { tab.pinned = true; this.store(); }
    f.draftAt = Date.now() + 600;
    this.recolor(f); if (this.seek) this.findAgain(cx); cx.notify();
  }

  /** The text the file is compared with: HEAD's, or the branch base's when Changes shows Branch. */
  async rebase(f, cx) {
    const s = this.state;
    if (!f.top || f.text == null || f.kind === "picture") return;
    const rev = s?.since;
    if (!rev || s.norepo) { f.base = null; f.blocks = []; return; }
    if (f.rev !== rev) { const entry = s.files.find((x) => x.path === f.path); f.base = await textAt(f.top, f.on, rev, entry?.old || f.path); f.rev = rev; }
    this.recolor(f); cx.notify();
  }
  recolor(f) {
    f.ver++;
    if (f.base == null) { f.blocks = []; return; }
    if (f.baseLines?.of !== f.base) { f.baseLines = f.base.split("\n"); f.baseLines.of = f.base; }
    f.blocks = f.base === f.text ? [] : lineDiff(f.baseLines, f.text.split("\n"));
    f.add = f.blocks.reduce((n, b) => n + b.bN, 0); f.del = f.blocks.reduce((n, b) => n + b.aN, 0);
  }

  /** Rereads the open file: an unedited one follows the disk, an edited one says they differ. */
  follow1(f, cx) {
    if (f.disk === null || f.checking) return;
    f.checking = true;
    cx.spawn(async (cx) => {
      const text = await readTextFile(this.abs(f), { on: f.on }).catch(() => undefined);
      f.checking = false;
      if (text === undefined || text === f.disk || !f.editor) return;
      if (text === null) f.gone = true;
      else if (f.dirty) f.theirs = text;
      else { f.gone = false; f.disk = text; const range = f.editor.selected_range(); f.text = text; f.lines = linesIn(text); f.editor.set_value(text); const end = Math.min(range.start, text.length); f.editor.set_selected_range({ start: end, end }); this.recolor(f); if (!f.focused) this.put(f, { at: end }, cx, false); }
      cx.notify();
    });
  }

  save(f, cx) {
    if (!f?.dirty || f.saving) return;
    if (f.on) { f.note = "Files on another machine are read only here"; return cx.notify(); }
    f.saving = true;
    const text = f.editor.value();
    cx.spawn(async (cx) => {
      try { await writeTextFile(this.abs(f), text, f.gone ? null : f.disk); f.disk = text; f.gone = false; f.theirs = null; f.dirty = f.editor.value() !== text; f.note = null; this.sure = null; this.dirty = true; this.draft(f); }
      catch (e) { const now = await readTextFile(this.abs(f)).catch(() => undefined); if (typeof now === "string" && now !== f.disk) f.theirs = now; else f.note = String(e?.message ?? e); }
      f.saving = false; cx.notify();
    });
  }
  settle(f, mine, cx) { f.disk = f.theirs; if (!mine) { f.dirty = false; this.fill(f, f.theirs); this.recolor(f); this.draft(f); } f.theirs = null; if (mine) { f.dirty = true; this.save(f, cx); } cx.notify(); }

  setEdit(f, on, cx) {
    if (!f?.editor || f.edit === on) return;
    if (on && f.on) { f.note = "Files on another machine are read only here"; return cx.notify(); }
    if (on && f.mode === "view") f.mode = "code";
    f.edit = on;
    let range = f.editor.selected_range();
    if (on) { const at = this.cursor(f).at; if (!f.vim.mode) range = { start: at, end: at }; f.vim = null; this.flash = null; }
    this.fill(f, f.text, range); this.last = null;
    if (on) { if (range.start === range.end && this.tall(f)) { const line = Math.floor(this.rows.offset / LINE), now = lineAt(f.text, range.end); if (now < line || now > line + this.rows.view / LINE) { const at = startOf(f.text, line + 2); f.editor.set_selected_range({ start: at, end: at }); } } f.editor.focus(); } else { f.focused = false; this.handle.focus(); this.put(f, { at: range.start }, cx, false); }
    cx.notify();
  }
  setMode(f, mode, cx) { if (f.edit && mode === "view") this.setEdit(f, false, cx); this.leave(); f.mode = mode; this.modes[f.kind] = mode; keep("modes", this.modes); cx.notify(); }
  setWrap(cx) { if (!this.file?.edit) this.leave(); this.wrap = !this.wrap; keep("codeWrap", this.wrap); const f = this.file; if (f?.editor) { this.fill(f, f.text, f.editor.selected_range()); if (f.vim) this.show(f, f.vim.at, "center"); } cx.notify(); }

  /** Keeps the caret on screen: the editor is as tall as its text, so it can't scroll the view itself. */
  caret(cx) {
    const f = this.file;
    if (!f?.focused || !f.asTall || f.mode !== "code" || window()?.active === false) return;
    const { end } = f.editor.selected_range();
    if (end === this.last) return;
    const first = this.last == null; this.last = end;
    if (!first) { this.show(f, end); cx.notify(); }
  }

  toLine(line, cx) {
    const f = this.file;
    if (!f?.editor) return;
    f.mode = "code";
    const at = startOf(f.text, line);
    f.editor.set_selected_range({ start: at, end: at }); this.last = at;
    this.show(f, at, "center");
    if (!f.edit) this.put(f, { at }, cx, false);
    this.flash = line; cx.notify();
  }

  // ---- the cursor while reading: vim motions, drawn as the editor's selection

  /** f.vim: { at, goal, mode, from }, or taken anew from a selection the mouse or a search made. */
  cursor(f) {
    const r = f.editor.selected_range(), v = f.vim;
    if (v && v.start === r.start && v.end === r.end) return v;
    const dragged = f.focused && r.end > r.start;
    return (f.vim = { at: dragged ? Math.max(r.start, r.end - 1) : r.start, from: r.start, mode: dragged ? "v" : null, goal: null });
  }
  xOf(f, at) { return GUTTER + PAD + colsOf(f.text.slice(lineStart(f.text, at), at), f.tab) * (this.char ?? 7.5); }
  put(f, v, cx, show = true) {
    if (!f.editor || f.edit) return;
    v.at = Math.min(v.at, f.text.length);
    f.editor.set_selected_range(covers(f.text, v));
    const { start, end } = f.editor.selected_range();
    f.vim = { goal: null, mode: null, from: v.at, ...v, start, end, line: lineAt(f.text, v.at) };
    this.last = end;
    if (f.mode === "code" && !this.grid(f) && this.handle.is_focused()) f.editor.focus();
    if (show) { this.flash = null; this.show(f, v.at); }
    cx.notify();
  }
  unselect(cx) { const f = this.file; if (f?.vim?.mode && !f.edit) this.put(f, { at: Math.min(f.vim.at, f.vim.from) }, cx, false); }

  /** Vim's reading keys in code; true when taken. */
  vimKey(e, f, cx) {
    const sym = /^[\^${}]$/.test(e.key_char ?? "") ? e.key_char : null, k = sym ?? (e.keystroke === "shift-g" ? "G" : e.keystroke), was = this.typed ?? "";
    this.typed = "";
    if (/^\d$/.test(k) && (k !== "0" || /^\d+$/.test(was))) { this.typed = (/^\d+$/.test(was) ? was : "") + k; return true; }
    const [, digits, lead] = /^(\d*)(\D?)$/.exec(was) ?? [, "", ""], count = digits ? Math.min(+digits, 1e6) : null, v = this.cursor(f), at = v.at;
    if (!lead && (k === "g" || k === "z" || (k === "y" && !v.mode))) { this.typed = digits + k; return true; }
    if (lead === "z") { if (k === "z") this.show(f, at, "center"); return true; }
    const yank = (a, b) => { cx.write_to_clipboard(f.text.slice(a, b)); return true; };
    if (lead === "y") { if (k !== "y") return true; let b = at; for (let n = count ?? 1; n > 0 && b < f.text.length; n--) b = lineEnd(f.text, b) + 1; return yank(lineStart(f.text, at), b); }
    const go = motion(f.text, v, lead === "g" ? (k === "g" ? "gg" : "") : k, count, Math.max(2, Math.floor(this.rows.view / LINE / 2)));
    if (go) {
      const g = this.grid(f), view = this.rows.view, half = Math.floor(view / LINE / 2), leap = { "ctrl-d": half, "ctrl-u": -half, pagedown: 2 * half - 2, space: 2 * half - 2, pageup: 2 - 2 * half }[k];
      if (g && (leap || /^(j|k|down|up)$/.test(k))) {
        const now = this.rows.now, line = lineAt(f.text, at), last = g.rows.length - 1;
        // A cursor scrolled out of sight comes back into view first.
        let top = this.rows.at(g.rows, now), low = this.rows.at(g.rows, now + view);
        if (g.rows[top].y < now - 1 && top < last) top++;
        if (g.rows[low].y + g.rows[low].h > now + view && low > top) low--;
        const near = Math.max(top, Math.min(Math.max(top, low), line)), start = startOf(f.text, near), from = { at: near === line ? at : Math.min(start + at - lineStart(f.text, at), lineEnd(f.text, start)), goal: v.goal };
        if (leap) { const by = this.rows.at(g.rows, g.rows[near].y + leap * LINE) - near || Math.sign(leap); Object.assign(go, motion(f.text, from, by > 0 ? "j" : "k", Math.abs(by))); this.rows.to(now + leap * LINE, 1, "top"); }
        else if (near !== line) Object.assign(go, motion(f.text, from, k, count));
      }
      if (f.focused && g) this.handle.focus();
      this.put(f, { ...v, ...go }, cx); return true;
    }
    if (lead) return true;
    if (k === "v" || k === "shift-v") { const mode = k === "v" ? "v" : "V"; this.put(f, { ...v, mode: v.mode === mode ? null : mode, from: v.mode ? v.from : at }, cx); if (f.focused && this.grid(f)) this.handle.focus(); return true; }
    if (k === "y") { yank(v.start, v.end); this.unselect(cx); return true; }
    if (k === "escape" && v.mode) { this.put(f, { at }, cx); return true; }
    if (k === "/") { this.startFind(cx, true); return true; }
    if (this.seek?.hits.length && (k === "n" || k === "shift-n")) { for (let n = count ?? 1; n > 0; n--) this.toHit(k === "n" ? 1 : -1, cx); return true; }
    return false;
  }

  /** The cursor's line while it is on screen. */
  lineSeen() {
    const f = this.file, line = f?.edit ? undefined : f?.vim?.line, g = f && this.grid(f), now = this.rows.now;
    if (line === undefined || !g) return line ?? null;
    const r = g.rows[Math.min(line, g.rows.length - 1)];
    return r.y + r.h > now && r.y < now + this.rows.view ? line : null;
  }
  /** The line this far down the screen. */
  lineDown(f, part) { const g = this.grid(f); return g ? this.rows.at(g.rows, this.rows.now + this.rows.view * part) : 0; }
  /** Next or previous changed block. */
  hop(by, cx) {
    const f = this.file;
    if (!f?.blocks.length) return;
    const mid = this.flash ?? this.lineSeen() ?? this.lineDown(f, 1 / 2);
    const next = by > 0 ? f.blocks.find((b) => b.b > mid) ?? f.blocks[0] : f.blocks.findLast((b) => b.b < mid) ?? f.blocks.at(-1);
    this.toLine(next.b, cx);
  }
  /** Shows what the change nearest the last stop was. */
  peekNear(cx) {
    const f = this.file, at = this.flash ?? this.lineSeen() ?? this.lineDown(f, 1 / 3);
    if (!f?.blocks.length || f.mode !== "code" || !this.grid(f)) return;
    let best = 0;
    f.blocks.forEach((b, i) => { if (Math.abs(b.b - at) < Math.abs(f.blocks[best].b - at)) best = i; });
    if (this.peek === best) this.peek = null; else { this.toLine(f.blocks[best].b, cx); this.peek = best; }
  }
  revert(f, b, cx) {
    if (!f.edit) this.setEdit(f, true, cx);
    const start = startOf(f.text, b.b), end = b.b + b.bN >= f.lines ? f.text.length : startOf(f.text, b.b + b.bN), old = f.baseLines.slice(b.a, b.a + b.aN);
    f.editor.set_selected_range({ start, end });
    f.editor.replace(old.length ? old.join("\n") + (end === f.text.length && !f.text.endsWith("\n") ? "" : b.b + b.bN >= f.lines ? "" : "\n") : "");
    this.changed(f, cx); this.peek = null; cx.notify();
  }

  // ---- find in the file

  /** vim: Enter keeps the matches for n and N instead of going to the next one. */
  startFind(cx, vim = false) {
    const f = this.file;
    if (!f?.editor) return;
    if (f.mode === "view") f.mode = "code";
    const r = f.editor.selected_range(), picked = !vim && r.end > r.start && (f.edit || this.cursor(f).mode) ? f.text.slice(r.start, r.end) : "";
    this.seek = { q: picked && !picked.includes("\n") ? picked : vim ? "" : this.seek?.q ?? "", vim, typing: true, hits: [], at: 0 };
    this.handle.focus(); this.findAgain(cx, r.start);
  }
  findAgain(cx, from = null) {
    const f = this.file, s = this.seek, q = s.q, sharp = q !== q.toLowerCase(), text = sharp ? f.text : f.text.toLowerCase();
    s.hits = []; s.of = f.text;
    if (q) for (let i = text.indexOf(q); i >= 0 && s.hits.length < 5000; i = text.indexOf(q, i + q.length)) s.hits.push(i);
    if (from !== null) { s.at = Math.max(0, s.hits.findIndex((i) => i >= from)); this.toHit(0, cx); }
    s.lines = new Set(s.hits.length < 1000 ? s.hits.map((i) => lineAt(f.text, i)) : []);
    cx.notify();
  }
  toHit(by, cx) {
    const s = this.seek, f = this.file;
    if (!s.hits.length) return;
    s.at = (s.at + by + s.hits.length) % s.hits.length;
    const start = s.hits[s.at], line = lineAt(f.text, start);
    f.editor.set_selected_range({ start, end: start + s.q.length }); this.last = start + s.q.length;
    if (!f.edit) { f.vim = { at: start, from: start, goal: null, mode: null, start, end: start + s.q.length, line }; if (!s.typing && !this.grid(f)) f.editor.focus(); }
    const seen = this.grid(f)?.rows[line], now = this.rows.now;
    this.show(f, start, seen && (seen.y < now || seen.y + seen.h + LINE > now + this.rows.view) ? "center" : "near");
    this.flash = line; cx.notify();
  }
  seekKey(e, cx) {
    const m = e.modifiers ?? {}, s = this.seek, set = (q) => { s.q = q; this.findAgain(cx, s.hits[s.at] ?? 0); };
    if (e.key === "escape") { this.seek = null; this.flash = null; }
    else if (e.key === "enter" && s.vim) { if (s.q) s.typing = false; else this.seek = null; }
    else if (e.key === "enter" || (m.platform && e.key === "g")) this.toHit(m.shift || e.keystroke.includes("shift") ? -1 : 1, cx);
    else if (e.key === "down") this.toHit(1, cx); else if (e.key === "up") this.toHit(-1, cx);
    else if (e.key === "backspace") set(m.platform || m.alt ? "" : s.q.slice(0, -1));
    else if (m.platform && e.key === "v") set(s.q + (cx.read_from_clipboard() ?? "").split("\n")[0]);
    else if (e.key_char && !m.control && !m.platform) set(s.q + e.key_char);
    else return false;
    return true;
  }
  seekBar(t) {
    const s = this.seek;
    return h_flex().id("seek").flex_none().h(34).px(10).gap(8).items_center().border_b(1).border_color(t.border).text_size(12.5).cursor_text().on_click((_e, cx) => { s.typing = true; this.handle.focus(); cx.notify(); })
      .child(svg(ICON("search")).size(12).flex_none().text_color(t.dim)).child(h_flex().flex_1().min_w(0).items_center().child(div().truncate().child(s.q)).when(s.typing, (e) => e.child(div().w(1).h(14).bg(t.accent))).when(!s.q, (e) => e.child(div().pl(2).text_color(t.dim).child("Find in this file"))))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(s.q ? (s.hits.length ? `${s.at + 1} of ${s.hits.length}` : "None") : ""))
      .child(tool(t, "seek-up", ICON("chevron-left"), "Previous (⇧↵)", false, (_e, cx) => this.toHit(-1, cx), 12)).child(tool(t, "seek-down", ICON("chevron-right"), "Next (↵)", false, (_e, cx) => this.toHit(1, cx), 12))
      .child(tool(t, "seek-x", ICON("x"), "Close (Esc)", false, (_e, cx) => { this.seek = null; this.flash = null; cx.notify(); }, 11));
  }

  comment(cx) {
    const f = this.file;
    if (!f?.editor || !f.top) return;
    const r = f.editor.selected_range(), a = lineAt(f.text, r.start) + 1, b = Math.max(a, lineAt(f.text, r.end > r.start ? r.end - 1 : r.end) + 1);
    this.composer.open({ top: f.top, path: f.path, lines: a === b ? String(a) : `${a}-${b}`, key: `n${b}` }, cx);
  }

  // ---- keys

  keyDown(e, cx) {
    if (this.inside && !e.modifiers?.platform) { this.inside = false; this.focus(); }
    const f = this.file, k = e.keystroke, stop = () => { cx.stop_propagation?.(); cx.notify(); };
    if (this.help) { this.help = false; return stop(); }
    if (this.composer.key(e, cx)) return stop();
    if (this.composer.typing || this.finding) return;
    if (k === "cmd-c" && f?.vim?.mode && !f.focused) { cx.write_to_clipboard(f.text.slice(f.vim.start, f.vim.end)); return stop(); }
    if (k === "cmd-f" || k === "ctrl-f") { this.startFind(cx); return stop(); }
    if (this.seek?.typing && !f?.focused && this.seekKey(e, cx)) return stop();
    if (k === "cmd-s" || k === "ctrl-s") { this.save(f, cx); return stop(); }
    if (f?.edit && f.mode === "code") { if (k === "escape") { this.setEdit(f, false, cx); stop(); } return; }
    if (e.modifiers?.platform || e.modifiers?.alt) return;
    if (e.key_char === "?") { this.help = true; return stop(); }
    if (f?.editor && f.mode === "code" && !this.treeHandle.is_focused() && this.vimKey(e, f, cx)) return stop();
    const view = f?.mode === "view" ? this.doc : this.rows, by = (px) => view.to(view.offset + px, 1, "top"), half = view.view / 2;
    const act = {
      j: () => by(60), down: () => by(60), k: () => by(-60), up: () => by(-60), "ctrl-d": () => by(half), "ctrl-u": () => by(-half), pagedown: () => by(2 * half - 40), pageup: () => by(40 - 2 * half), space: () => by(2 * half - 40),
      g: () => view.to(0, 1, "top"), "shift-g": () => view.to(view.scroll.content_size().height, 1, "top"),
      n: () => this.hop(1, cx), p: () => this.hop(-1, cx), i: () => this.setEdit(f, true, cx), c: () => this.comment(cx), s: () => this.composer.send(this.top, "my changes", cx),
      m: () => f && f.kind !== "code" && this.setMode(f, f.mode === "view" ? "code" : "view", cx), "shift-w": () => this.setWrap(cx), t: () => this.treeKeys(!this.sideShown(), cx), "shift-b": () => this.treeKeys(!this.sideShown(), cx), tab: () => this.treeKeys(!this.treeHandle.is_focused(), cx, true), "shift-c": () => this.composer.list(this.top, cx), q: () => this.host.close(), f: () => this.host.zoom(),
      d: () => f && this.changes().has(f.path) && openChange(f.path), x: () => f && this.close(f.path, cx), "]": () => this.step(1, cx), "[": () => this.step(-1, cx), "/": () => this.find(cx), o: () => this.peekNear(cx), r: () => (f?.blocks[this.peek] ? this.revert(f, f.blocks[this.peek], cx) : false), "shift-y": () => { if (f) cx.write_to_clipboard(f.path); },
      escape: () => { if (this.peek != null) this.peek = null; else if (this.seek) this.seek = this.flash = null; else if (this.at.home) pin(this.at, null); else return false; },
    }[k];
    if (!act || act() === false) return;
    stop();
  }
  /** Opens the tree with the keyboard in it, at the open file; or closes it (keep: only leaves it) for the code. */
  treeKeys(on, cx, keep = false) {
    if (on) { this.setSide(true, cx); if (this.tab?.top) this.reveal(this.tab.path, cx); this.pick = Math.max(0, this.treeRows().findIndex((r) => r.path === this.tab?.path)); this.treeHandle.focus(); }
    else if (this.tab) { if (!keep || this.narrow()) this.setSide(false, cx); this.handle.focus(); }
    cx.notify();
  }
  treeOn() { return this.finding || this.treeHandle.is_focused(); }
  setSide(on, cx) { if (this.narrow()) this.over = on; else { this.open = on; keep("filesSide", on); } cx.notify(); }
  find(cx) { this.setSide(true, cx); this.finding = true; this.pick = 0; this.treeHandle.focus(); cx.notify(); }

  /** Search runs one read at a time and always ends on the last thing typed. */
  search(text, cx) {
    this.query = text; this.pick = 0; cx.notify();
    if (!text.trim()) { this.hits = null; return; }
    if (this.searching) return;
    this.searching = true;
    cx.spawn(async (cx) => {
      let done;
      try { while (done !== this.query && this.query.trim()) { done = this.query; const r = await read({ cwd: this.top, on: this.at.on }, "find", done, "200"); this.hits = { count: +r.count[0][0], paths: this.withFresh(done, (r.files?.[0]?.[0] ?? "").split("\n").filter(Boolean)) }; cx.notify(); } }
      catch (e) { this.hits = { count: 0, paths: [] }; } finally { this.searching = false; if (!this.query.trim()) this.hits = null; cx.notify(); }
    });
  }
  withFresh(q, paths) { const words = q.toLowerCase().split(/\s+/).filter(Boolean); return [...this.state.fresh.map((f) => f.path).filter((p) => words.every((w) => p.toLowerCase().includes(w))), ...paths]; }

  treeKey(e, cx) {
    const m = e.modifiers ?? {}, list = this.treeRows(), stop = () => { cx.stop_propagation?.(); cx.notify(); };
    const go = (by) => { this.pick = Math.max(0, Math.min(list.length - 1, (this.pick ?? -1) + by)); const r = list[this.pick]; if (r) this.tree.to(r.y, r.h); };
    if (e.key === "down" || (m.control && e.key === "n")) go(1);
    else if (e.key === "up" || (m.control && e.key === "p")) go(-1);
    else if (e.key === "enter") { const r = list[this.pick ?? 0]; if (r) { if (r.dir) this.toggle(r.path, cx); else { this.finding = false; this.openTab({ path: r.path, top: this.top, on: this.at.on }, null, cx, true); } } }
    else if (e.key === "escape") { if (this.query) this.search("", cx); else if (this.finding) { this.finding = false; } else this.treeKeys(false, cx, true); }
    else if (!this.finding) {
      const r = list[this.pick];
      const half = Math.floor(this.tree.view / ROW / 2), k = e.keystroke;
      if (k === "j") go(1); else if (k === "k") go(-1); else if (k === "ctrl-d") go(half); else if (k === "ctrl-u") go(-half); else if (k === "g") go(-list.length); else if (k === "shift-g") go(list.length);
      else if ((k === "space" || (e.key === "l" && r && !r.dir)) && r) { if (r.dir) this.toggle(r.path, cx); else { this.openTab({ path: r.path, top: this.top, on: this.at.on }, null, cx); if (k === "space" && !this.narrow()) this.treeHandle.focus(); } }
      else if ((e.key === "right" || e.key === "l") && r?.dir) this.toggle(r.path, cx, true);
      else if ((e.key === "left" || e.key === "h") && r) { const dir = r.dir && this.root.open.has(r.path) ? r.path : folder(r.path); if (dir) { this.toggle(dir, cx, false); this.pick = Math.max(0, this.treeRows().findIndex((x) => x.path === dir)); } }
      else if (e.keystroke === "/") this.finding = true; else return false;
    }
    else if (e.key === "backspace") this.search(m.platform || m.alt ? "" : this.query.slice(0, -1), cx);
    else if (m.platform && e.key === "v") this.search(this.query + (cx.read_from_clipboard() ?? "").trim(), cx);
    else if (e.key_char && !m.control && !m.platform) this.search(this.query + e.key_char, cx);
    else return false;
    stop(); return true;
  }

  // ---- drawing

  narrow() { return this.width < 620; }
  sideShown() { return this.narrow() ? Boolean(this.over) : this.open ?? true; }
  codeWidth() { return this.width - (this.sideShown() && !this.narrow() && this.file ? this.sideW : 0); }

  /** Changed paths, and the folders with one in them. */
  changes() {
    if (this.marks) return this.marks;
    const m = new Map();
    for (const f of this.state.files) { m.set(f.path, f.status); for (let d = folder(f.path); d && !m.has(d + "/"); d = folder(d)) m.set(d + "/", true); }
    return (this.marks = m);
  }

  treeRows() {
    const root = this.root;
    if (this.hits && this.query.trim()) return this.hits.paths.map((path, i) => ({ path, hit: true, y: i * 38, h: 38 }));
    const memo = `${root.key}|${root.ver}`;
    if (memo === this.treeMemo) return this.treeList;
    const out = [];
    const walk = (dir, depth) => {
      const got = root.dirs.get(dir);
      for (const x of got?.items ?? []) {
        const path = dir ? `${dir}/${x.name}` : x.name;
        out.push({ path, name: x.name, dir: x.dir, ignored: x.ignored, depth });
        if (x.dir && root.open.has(path)) walk(path, depth + 1);
      }
      if (got?.more) out.push({ path: `${dir}/…`, name: "3,000 shown, search for the rest", note: true, depth });
    };
    walk("", 0);
    out.forEach((r, i) => { r.y = i * ROW; r.h = ROW; });
    this.treeMemo = memo; this.treeList = out;
    return out;
  }

  sidebar(t) {
    const rows = this.treeRows(), marks = this.changes(), active = this.root.active;
    if (this.showing && !this.hits) { const r = rows.find((x) => x.path === this.showing); if (r) { this.tree.total = rows.length * ROW; this.tree.to(r.y, ROW); this.showing = null; } }
    const driven = this.finding || this.treeHandle.is_focused();
    const row = (r, i) => {
      const on = r.path === active, mark = marks.get(r.dir ? r.path + "/" : r.path), key = this.pick === i && driven;
      const el = h_flex().id(`f-${r.path}`).pl(r.hit ? 10 : 8 + r.depth * 12).pr(8).gap(6).items_center().rounded(5).cursor_pointer().text_size(12.5).when(on, (e) => e.bg(t.selected)).when(key, (e) => e.bg(t.accent + "33")).hover((s) => s.bg(t.hover));
      if (r.note) return el.text_color(t.dim).text_size(11.5).child(r.name);
      if (r.hit) return el.on_click((_e, cx) => { this.finding = false; this.openTab({ path: r.path, top: this.top, on: this.at.on }, null, cx); })
        .child(fileIcon(r.path, t)).child(v_flex().flex_1().min_w(0).child(lit(t, base(r.path), hitsIn(base(r.path), this.query))).child(div().truncate().text_size(10.5).text_color(t.dim).child(folder(r.path) || " ")));
      const ink = mark && mark !== true ? tone(mark, t) : r.ignored ? t.dim : r.dir ? t.muted : t.foreground;
      return el.drag_paths([`${this.top}/${r.path}`], { on: this.at.on })
        .on_mouse_down("left", (e, cx) => { if (e.click_count === 2 && !r.dir) this.openTab({ path: r.path, top: this.top, on: this.at.on }, null, cx, true); })
        .on_click((_e, cx) => { this.pick = i; if (r.dir) { this.toggle(r.path, cx); this.treeHandle.focus(); } else this.openTab({ path: r.path, top: this.top, on: this.at.on }, null, cx); })
        .child(r.dir ? svg(ICON(this.root.open.has(r.path) ? "chevron-down" : "chevron-right")).size(11).flex_none().text_color(t.dim) : fileIcon(r.path, t, 13))
        .child(div().flex_1().min_w(0).truncate().text_color(ink).child(r.name))
        .when(mark === true, (e) => e.child(div().size(5).flex_none().rounded(3).bg(t.ansi3))).when(Boolean(mark) && mark !== true, (e) => e.child(div().flex_none().text_size(10.5).font_medium().text_color(ink).child(letter(mark))));
    };
    return v_flex().id("files-side").size_full().track_focus(this.treeHandle).on_key_down((e, cx) => { if (!this.help && this.treeHandle.is_focused()) this.treeKey(e, cx); })
      .child(h_flex().h(32).flex_none().px(10).gap(7).items_center().text_size(12).child(svg(ICON("search")).size(12).flex_none().text_color(t.dim))
        .child(h_flex().id("files-find").flex_1().min_w(0).h_full().items_center().cursor_text().on_click((_e, cx) => { this.finding = true; this.treeHandle.focus(); cx.notify(); })
          .when(Boolean(this.query), (e) => e.child(div().truncate().child(this.query))).when(Boolean(this.finding), (e) => e.child(div().w(1).h(14).bg(t.accent))).when(!this.query && !this.finding, (e) => e.child(div().text_color(t.dim).child(`Search ${this.top ? base(this.top) : "files"}${this.file?.mode === "code" ? "" : "  /"}`))))
        .when(Boolean(this.hits), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(this.hits.count > 200 ? "200+" : String(this.hits.paths.length)))))
      .child(div().flex_1().min_h(0).px(4).child(rows.length ? this.tree.draw(rows, rows.length * rows[0].h + 8, row) : div().p(8).text_size(12).text_color(t.dim).child(this.error ?? (this.hits ? "No file matches" : this.reading ? "Reading files…" : "Empty folder"))));
  }

  tabs(t) {
    const root = this.root;
    return h_flex().h(40).flex_none().pl(6).pr(8).gap(4).items_center().border_b(1).border_color(t.border)
      .child(h_flex().id("file-tabs").flex_1().min_w(0).gap(2).items_center().overflow_x_scroll().track_scroll(this.strip).children(root.tabs.map((tab) => {
        const on = tab.path === root.active, f = root.files.get(tab.path);
        return h_flex().id(`tab-${tab.path}`).h(26).pl(8).pr(5).gap(6).flex_none().items_center().rounded(6).cursor_pointer().text_size(12.5).when(on, (e) => e.bg(t.selected)).text_color(on ? t.foreground : t.muted).when(!tab.pinned, (e) => e.italic()).hover((s) => s.bg(t.hover)).tooltip(tab.path)
          .on_mouse_down("left", (e, cx) => { if (e.click_count === 2) { tab.pinned = true; this.store(); cx.notify(); } }).on_mouse_down("middle", (_e, cx) => this.close(tab.path, cx)).on_click((_e, cx) => this.openTab(tab, null, cx))
          .child(fileIcon(tab.path, t, 13)).child(div().max_w(180).truncate().child(base(tab.path)))
          .child(div().id(`x-${tab.path}`).size(16).flex_none().flex().items_center().justify_center().rounded(4).text_color(f?.dirty ? t.working : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { cx.stop_propagation(); this.close(tab.path, cx); }).child(f?.dirty ? div().size(7).rounded(4).bg(t.working) : svg(ICON("x")).size(10)));
      })).when(!root.tabs.length, (e) => e.child(div().pl(6).text_size(13).font_medium().child(this.top ? base(this.top) : "Files"))))
      .when(Boolean(this.at?.home), (e) => e.child(elsewhere(t, this.at, this.state?.branch || base(this.at.cwd))))
      .when(root.tabs.length > 0, (e) => e.child(tool(t, "files-tree", OWN("tree"), "File tree (t or ⇧B)", this.sideShown(), (_e, cx) => this.setSide(!this.sideShown(), cx)))).child(zoomButton(t, this.host));
  }

  crumbs(t, f) {
    const parts = f.path.split("/").filter(Boolean), name = parts.pop(), changed = this.changes().get(f.path);
    return h_flex().h(32).flex_none().px(10).gap(4).items_center().border_b(1).border_color(t.border).text_size(12)
      .child(h_flex().flex_1().min_w(0).overflow_hidden().items_center().children(parts.map((part, i) => h_flex().flex_initial().min_w(0).items_center()
        .child(div().id(`crumb-${i}`).min_w(0).truncate().px(2).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { const dir = parts.slice(0, i + 1).join("/"); this.setSide(true, cx); this.reveal(`${dir}/x`, cx); this.showing = dir; }).child(part)).child(div().flex_none().text_color(t.dim).child("/"))))
        .child(div().flex_none().px(2).text_color(t.foreground).child(name)))
      .when(f.base === null && changed && changed !== true, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi2).child("New file")))
      .when(Boolean(f.vim?.mode) && !f.edit && f.mode === "code", (e) => e.child(div().flex_none().px(5).rounded(4).bg(t.accent + "2e").text_color(t.accent).text_size(10.5).child(f.vim?.mode === "V" ? "V-LINE" : "VISUAL")))
      .when(f.blocks.length > 0, (e) => e.child(h_flex().id("file-changes").flex_none().h(22).px(6).gap(5).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip("Next change (n)").on_click((_e, cx) => this.hop(1, cx)).font_family(mono()).text_size(11)
        .child(div().text_color(t.ansi2).child(`+${f.add}`)).child(div().text_color(t.ansi1).child(`−${f.del}`))))
      .when(f.kind !== "code" && Boolean(f.editor), (e) => e.child(segments(t, "mode", [["view", OWN("eye"), "Rendered (m)"], ["code", OWN("code"), "Source (m)"]], f.mode, (m, cx) => this.setMode(f, m, cx))))
      .when(Boolean(changed) && changed !== true, (e) => e.child(tool(t, "file-diff", OWN("diff"), "Show its diff (d)", false, () => openChange(f.path))))
      .when(Boolean(f.editor) && f.mode === "code", (e) => e.child(tool(t, "file-wrap", OWN("wrap"), "Wrap long lines (⇧W)", this.wrap || f.kind === "markdown", (_e, cx) => this.setWrap(cx))).when(Boolean(f.top), (e) => e.child(tool(t, "file-comment", OWN("comment"), "Comment on the selected lines (c)", false, (_e, cx) => this.comment(cx)))))
      .when(!f.on, (e) => e.child(tool(t, "file-open", OWN("external"), "Open in its app", false, () => exec(window()?.platform === "macos" ? "open" : "xdg-open", [this.abs(f)]).catch(() => {}))))
      .when(Boolean(f.editor), (e) => e.child(h_flex().id("file-edit").flex_none().h(22).px(7).gap(5).items_center().rounded(5).cursor_pointer().text_size(11.5).when(Boolean(f.edit), (x) => x.bg(t.accent + "2e").text_color(t.accent)).when(!f.edit, (x) => x.text_color(t.muted)).hover((s) => s.bg(t.hover)).tooltip(f.dirty ? "Save (⌘S)" : f.edit ? "Stop editing (Esc)" : "Edit (i)")
        .on_click((_e, cx) => (f.dirty ? this.save(f, cx) : this.setEdit(f, !f.edit, cx))).child(svg(OWN(f.dirty ? "save" : "pencil")).size(12)).child(f.saving ? "Saving…" : f.dirty ? "Save" : f.edit ? "Editing" : "Edit")));
  }

  banner(t, text, actions, color = t.ansi3) {
    return h_flex().flex_none().min_h(32).px(12).py(4).gap(8).items_center().bg(color + "1f").text_size(12).child(div().flex_1().min_w(0).child(text))
      .children(actions.map(([label, click]) => div().id(`act-${label}`).flex_none().px(8).h(22).flex().items_center().rounded(5).bg(t.raised).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => click(cx)).child(label)));
  }

  code(t, f) {
    const tint = (b) => (b.aN && b.bN ? t.ansi3 : t.ansi2);
    const g = this.grid(f), tall = g?.end ?? f.lines * LINE, span = Math.min(this.rows.view, tall), yAt = (i) => (g ? g.rows[i]?.y ?? g.end : i * LINE);
    const ruler = div().absolute().top(0).right(0).w(4).h_full().children(f.blocks.slice(0, 400).map((b) => div().absolute().right(0).w(4).top(Math.round(span * yAt(b.b) / tall)).h(Math.max(3, Math.round(span * (yAt(b.b + b.bN) - yAt(b.b)) / tall))).bg(b.bN ? tint(b) : t.ansi1)));
    const editor = g?.cols ? null : Editor.new(f.editor).font_family(mono()).text_size(FONT).line_height(LINE / FONT);
    if (!g) return div().relative().size_full().pt(4).on_size_change((s) => { this.rows.view = s.height / settings().zoom; }).child(editor.size_full()).child(ruler);
    const total = g.end + Math.max(60, this.rows.view * 0.4), colors = g.cols ? ink(t) : null;
    // Another width wraps differently: the line on top stays there.
    if (g.was) { const old = g.was, now = this.rows.now; g.was = null; if (old.of === g.of && now > 10) { const top = this.rows.at(old.rows, now); this.rows.total = total; this.rows.to(g.rows[top].y, 1, "top"); } }
    const by = new Map();
    f.blocks.forEach((b, i) => { if (b.bN) for (let k = 0; k < b.bN; k++) by.set(b.b + k, i); });
    const cuts = new Map(f.blocks.map((b, i) => [b.b, i]).filter(([, i]) => !f.blocks[i].bN));
    const v = f.edit || f.focused ? null : f.vim, here = v?.line ?? -1;
    if (f.linesOf !== f.text) { f.linesOf = f.text; f.split = f.text.split("\n"); f.widest = f.split.reduce((n, line) => (line.length * 2 > n || line.includes("\t") ? Math.max(n, colsOf(line, f.tab)) : n), 0); }
    const need = GUTTER + PAD + f.widest * (this.char ?? 7.5) + 24, width = !g.cols && need > this.rows.across ? need : null;
    const a = v?.mode || this.seek ? lineAt(f.text, v?.start ?? 0) : here, b = v?.mode ? lineAt(f.text, Math.max(v.start, v.end - 1)) : a;
    // Unseen text pushes the block to its column, so tabs and wide letters line up.
    const block = (i, from, to, color) => {
      const line = f.split[i] ?? "", cuts = [0, ...g.rows[i].cuts, Math.max(line.length, to)];
      return cuts.slice(0, -1).flatMap((start, k) => {
        const a = Math.max(from, start), b = Math.min(to, cuts[k + 1]);
        if (a >= b && !(line.length === 0 && k === 0)) return [];
        return [h_flex().absolute().left(GUTTER + PAD).top(k * LINE).h(LINE).whitespace_nowrap().text_color("#00000000").child(div().flex_none().child(line.slice(start, a))).child(div().flex_none().h(LINE).rounded(2).bg(color).child(line.slice(a, b) || " "))];
      });
    };
    const marks = (i) => {
      if (!v || i < Math.min(a, here) || i > Math.max(b, here)) return [];
      const line = f.split[i] ?? "", out = [];
      if ((v.mode || v.end - v.start > 2) && i >= a && i <= b) out.push(...block(i, i === a ? v.start - lineStart(f.text, v.start) : 0, i === b && v.mode !== "V" ? v.end - lineStart(f.text, Math.max(v.start, v.end - 1)) : line.length, t.accent + "40"));
      if (i === here) { const col = v.at - lineStart(f.text, v.at); out.push(...block(i, col, col + 1, t.accent + "a0")); }
      return out;
    };
    // Text drawn here takes the mouse here: a click moves the cursor, a drag selects, whole lines from the numbers.
    const take = (i, drag) => (e, cx) => {
      if (drag ? !this.pull || e.pressed_button !== "left" : this.composer.typing) return;
      const z = settings().zoom, p = e.local_position, x = p ? p.x / z - GUTTER - PAD : 0, at = startOf(f.text, i) + (p ? placeAt(f.split[i] ?? "", g.rows[i].cuts, f.tab, this.char ?? 7.5, x, p.y / z / LINE) : 0);
      if (drag) { if (at !== f.vim?.at && (f.vim?.mode || at !== this.pull.from)) this.put(f, { at, ...this.pull }, cx, false); return; }
      const more = e.modifiers?.shift && f.vim;
      this.handle.focus(); this.flash = null;
      this.pull = { from: more ? (f.vim.mode ? f.vim.from : f.vim.at) : at, mode: x < -PAD ? "V" : "v" };
      if (e.click_count === 2 && x >= 0) { const [from, end] = wordAt(f.text, at); this.pull.from = from; this.put(f, { at: end, from, mode: "v" }, cx, false); }
      else this.put(f, more ? { at, ...this.pull } : { at }, cx, false);
    };
    const row = (r, i) => {
      const at = by.get(i), cut = cuts.get(i), hit = at ?? cut, c = at === undefined ? null : tint(f.blocks[at]);
      return h_flex().id(`n-${i}`).items_start().when(g.cols > 0, (e) => e.on_mouse_down("left", take(i, false)).on_mouse_move(take(i, true))).when(Boolean(c), (e) => e.bg(c + "17")).when(this.flash === i ? !c || Boolean(this.seek) : Boolean(this.seek?.lines?.has(i)), (e) => e.bg(t.accent + (this.flash === i ? "38" : "1c"))).when(here === i && !c && this.flash !== i, (e) => e.bg(t.hover))
        .children(marks(i)).when(g.cols > 0, (e) => e.child(v_flex().absolute().left(GUTTER + PAD).top(0).children((r.cuts.length ? wrap(tokensOf(r, g.rows, f.path), r.cuts) : [tokensOf(r, g.rows, f.path)]).map((toks) => painted(toks, colors, LINE)))))
        .child(h_flex().id(`nn-${i}`).relative().w(GUTTER - 8).h(LINE).flex_none().items_center().justify_end().pr(12).text_size(11).text_color(here === i ? t.foreground : c ?? t.dim).child(String(i + 1))
          .when(Boolean(c), (e) => e.child(div().absolute().left(0).top(0).w(3).h(r.h).bg(c))).when(cut !== undefined, (e) => e.child(div().absolute().left(0).top(-1).w(GUTTER - 12).h(2).bg(t.ansi1)))
          .when(hit !== undefined, (e) => e.cursor_pointer().hover((s) => s.bg(t.accent + "33")).tooltip("What it was (o)").on_click((_e, cx) => { this.peek = this.peek === hit ? null : hit; cx.notify(); })));
    };
    const peek = this.peek != null ? f.blocks[this.peek] : null;
    // The editor scrolls half its height past its end, inside itself: at twice its text it has nowhere to go.
    return div().relative().size_full()
      .child(this.rows.draw(g.rows, total, row, { width, over: [...(editor ? [editor.absolute().left(GUTTER).right(0).top(6).h(2 * f.lines * LINE + 200)] : []), ...(peek ? [this.was(t, f, peek)] : [])] })).child(ruler);
  }

  /** A changed block's old lines, under it. */
  was(t, f, b) {
    const old = f.baseLines.slice(b.a, b.a + b.aN), more = old.length - 14;
    return v_flex().id("was").absolute().left(GUTTER - 8).w(this.rows.across - GUTTER - 6).top((this.grid(f).rows[b.b + b.bN]?.y ?? this.grid(f).end) + 2).rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_lg().overflow_hidden()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(h_flex().h(30).px(10).gap(8).items_center().border_b(1).border_color(t.border).font_family(settings().ui_font_family ?? "Inter").text_size(12)
        .child(div().flex_1().text_color(t.muted).child(old.length ? `Was ${plural(old.length, "line")}` : `Added ${plural(b.bN, "line")}`))
        .child(tool(t, "was-revert", OWN("undo"), "Put it back (r), saved with ⌘S", false, (_e, cx) => this.revert(f, b, cx), 13)).child(tool(t, "was-close", ICON("x"), "Close (Esc)", false, (_e, cx) => { this.peek = null; cx.notify(); }, 12)))
      .children(old.slice(0, 14).map((line) => div().h(LINE).px(10).bg(t.ansi1 + "1a").truncate().text_color(t.muted).child(line.replace(/\t/g, "    ") || " ")))
      .when(more > 0, (e) => e.child(div().h(LINE).px(10).text_color(t.dim).child(`… ${plural(more, "more line")}`)));
  }

  /** Markdown as a page: front matter as a code block. The Markdown view draws no pictures,
   *  so lines that only hold local ones split it. */
  page(t, f) {
    if (f.page?.text !== f.text) {
      const lines = f.text.split("\n"), parts = [], dir = folder(this.abs(f));
      let part = null, fence = null;
      if (lines[0] === "---") { const end = lines.indexOf("---", 1); if (end > 0) { lines[0] = "```yaml"; lines[end] = "```"; } }
      lines.forEach((line) => {
        const mark = /^\s*(```+|~~~+)/.exec(line)?.[1];
        if (mark) fence = fence ? (mark.startsWith(fence) ? null : fence) : mark;
        const srcs = fence || f.on ? [] : [...line.matchAll(/!\[[^\]]*\]\(<?([^)\s>]+)|<img\b[^>]*?\bsrc=["']([^"']+)/g)].map((m) => decodeURI(m[1] ?? m[2])).filter((src) => PICTURE.test(src) && !/^[a-z]+:/i.test(src));
        if (srcs.length && !line.replace(/!\[[^\]]*\]\([^)]*\)|<[^>]*>|\[(?=\s*!?\[?)|\]\([^)]*\)/g, "").trim()) { parts.push({ pics: srcs.map((src) => (src[0] === "/" ? src : `${dir}/${src.replace(/^\.\//, "")}`)) }); part = null; return; }
        if (!part) { parts.push((part = { text: "" })); }
        part.text += line + "\n";
      });
      f.page = { text: f.text, parts };
    }
    const body = f.page.parts.map((part, i) => {
      if (part.pics) return h_flex().flex_wrap().gap(8).py(10).children(pictures(part.pics, this.cx).map((src, k) => (src ? image(src).max_w_full() : div().text_size(12).text_color(t.dim).child(src === null ? `Picture not found: ${base(part.pics[k])}` : ""))));
      const view = TextView.markdown(`md-${f.path}-${i}`, part.text).selectable(true).on_link_click((url, cx) => this.link(f, url, cx));
      return div().w_full().child(view);
    });
    return this.doc.free(div().w_full().flex().justify_center().child(v_flex().w_full().max_w(1280).px(28).pt(20).pb(80).font_family(settings().ui_font_family ?? "Inter").text_size(14).children(body)));
  }
  link(f, url, cx) {
    if (/^[a-z]+:/i.test(url) && !url.startsWith("file:")) return void exec(window()?.platform === "macos" ? "open" : "xdg-open", [url]).catch(() => {});
    const [path, anchor] = decodeURIComponent(url.replace(/^file:\/\//, "")).split("#");
    if (!path) return;
    const parts = [];
    for (const p of (path[0] === "/" ? path : `${folder(this.abs(f))}/${path}`).split("/")) { if (p === "..") parts.pop(); else if (p && p !== ".") parts.push(p); }
    this.openPath("/" + parts.join("/"), /^L\d+/.test(anchor ?? "") ? +anchor.slice(1).match(/\d+/)[0] : null, cx);
  }

  content(t, f) {
    if (f.error) return empty(t, OWN("file"), f.error, this.abs(f));
    if (!f.ready) return div().p(14).text_size(12).text_color(t.dim).child("Opening…");
    if (f.kind === "picture" && f.mode === "view") {
      if (f.on) return empty(t, OWN("image"), "Pictures on another machine aren't shown");
      const [src] = pictures([this.abs(f)], this.cx);
      return src === null ? empty(t, OWN("image"), "Can't show this picture") : div().size_full().p(24).flex().items_center().justify_center().when(Boolean(src), (e) => e.child(image(src).max_w_full().max_h_full()));
    }
    if (f.kind === "markdown" && f.mode === "view") return this.page(t, f);
    if (f.asTall !== this.tall(f)) this.cx.spawn(async (cx) => { if (f.asTall !== this.tall(f)) { this.fill(f, f.text, f.editor.selected_range()); cx.notify(); } });
    return this.code(t, f);
  }

  render(cx) {
    this.cx = cx;
    this.follow(cx);
    const t = theme(), f = this.file, tab = this.tab, sideOn = !tab || this.sideShown(), narrow = this.narrow();
    if (this.landing && f?.ready) { const go = this.landing; this.landing = null; cx.spawn(async (cx) => this.land(f, go, cx)); }
    const body = !this.at?.cwd ? empty(t, OWN("file"), "No folder") : !tab || (sideOn && narrow) ? div().flex_1().min_h(0).child(this.sidebar(t))
      : h_flex().flex_1().min_h(0).items_stretch()
        .child(v_flex().flex_1().min_w(0).h_full()
          .when(Boolean(f), (e) => e.child(this.crumbs(t, f)))
          .when(Boolean(f?.theirs), (e) => e.child(this.banner(t, "This file changed on disk while you were editing it.", [["Load theirs", (cx) => this.settle(f, false, cx)], ["Keep mine", (cx) => this.settle(f, true, cx)]])))
          .when(this.sure === tab?.path && Boolean(f?.dirty), (e) => e.child(this.banner(t, "Not saved yet.", [["Save", (cx) => this.save(f, cx)], ["Discard", (cx) => this.close(tab.path, cx)], ["Cancel", (cx) => { this.sure = null; cx.notify(); }]])))
          .when(Boolean(f?.gone), (e) => e.child(this.banner(t, "This file was deleted on disk.", [["Close", (cx) => { f.dirty = false; this.close(tab.path, cx); }]], t.ansi1)))
          .when(Boolean(f?.note), (e) => e.child(this.banner(t, f.note, [["OK", (cx) => { f.note = null; cx.notify(); }]], t.ansi1)))
          .when(Boolean(this.seek && f?.editor), (e) => e.child(this.seekBar(t)))
          .child(div().flex_1().min_h(0).relative().overflow_hidden().font_family(mono()).text_size(FONT).child(f ? this.content(t, f) : div()))
          .when(Boolean(this.composer.on), (e) => { this.composer.font = settings().ui_font_family ?? "Inter"; return e.child(div().p(8).child(this.composer.draw(t))); }))
        .when(sideOn, (e) => e.child(side(t, this, "files-resize", this.sidebar(t))));
    const root = v_flex().id("files").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_key_down((e, cx) => this.keyDown(e, cx)).on_window_mouse_up("left", () => { this.pull = null; })
      .on_size_change((size, cx) => { const w = size.width / settings().zoom; if (Math.abs(w - this.width) >= 1) { this.width = w; cx.notify(); } });
    return dragging(root, this, () => keep("filesSideWidth", this.sideW)).child(this.tabs(t)).child(body)
      .children([this.top ? this.composer.bar(t, this.top, "my changes", (c, cx) => { this.openPath(`${this.top}/${c.path}`, parseInt(c.lines, 10), cx); this.composer.open({ top: this.top, path: c.path, lines: c.lines, key: c.key }, cx, c); }) : null, this.help ? helpSheet(t, HELP, this.width > 700, (cx) => { this.help = false; cx.notify(); }) : null].filter(Boolean))
      .child(div().absolute().top(-100).left(0).id("code-char").font_family(mono()).text_size(FONT).whitespace_nowrap().on_size_change((size, cx) => { const w = size.width / settings().zoom / 100; if (w > 3 && Math.abs(w - (this.char ?? 0)) > 0.01) { this.char = w; cx.notify(); } }).child("0".repeat(100)));
  }
}
