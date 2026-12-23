// The Changes view: every changed file's diff in one scroll, with a file tree, viewed marks and comments.
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Popup, ScrollHandle } from "gpui-base";
import { nextCommand, run, theme, settings } from "herdr";
import { Branches } from "./branches.js";
import { Composer } from "./composer.js";
import { split, tokensOf } from "./diff.js";
import { breaks, wrap } from "./highlight.js";
import { Watch, branchesOf, commentsOf, keep, load, loadPatch, location, newSide, openFile, stateOf, store, stored, visible, pictures, beat, pin, zoom } from "./repo.js";
import { ICON, OWN, Rows, STATUS, ago, base, counts, dragging, empty, fileIcon, folder, ink, letter, mono, painted, plural, segments, side, helpSheet, elsewhere, outline, stretchButton, tone, tool } from "./ui.js";

const LINE = 20, FONT = 12.5, HEAD = 34, GAP = 26, NUM = 38, BIG = 800, ROWS = 12000;
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;
const LOCK = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$|\.min\.(js|css)$/;
const idOf = (row) => (row.kind === "-" ? `o${row.old}` : `n${row.next}`);

const HELP = [
  ["Move", [["j k", "line"], ["⇧J ⇧K", "stretch the selection"], ["n p", "next, previous file"], ["ctrl-d ctrl-u", "half a page"], ["g ⇧G", "top, bottom"]]],
  ["Review", [["c", "comment"], ["⇧C", "pending comments"], ["s", "send them to the agent"], ["v", "viewed, and on to the next"], ["x ⇧X", "fold the file, all files"], ["o", "open in Files"], ["y", "copy"]]],
  ["What it shows", [["tab", "Uncommitted or Branch"], ["b", "base branch"], ["⇧B", "switch branch"], ["l", "one commit"], ["r", "refresh"]]],
  ["Look", [["t", "file tree"], ["/", "filter files"], ["u", "side by side"], ["w", "wrap"], ["i", "ignore whitespace"], ["f", "full screen"], ["q", "close the panel"]]],
];

export class Changes {
  constructor(cx) {
    this.handle = cx.focus_handle();
    this.scope = stored("scope", "work"); this.bases = stored("bases", {}); this.sha = null;
    this.ws = stored("ws", false); this.wrap = stored("wrap", true); this.split = stored("split", false);
    this.open = stored("side", null); this.sideW = stored("sideWidth", 230); this.width = 500; this.char = FONT * 0.6;
    this.viewed = stored("viewed", {}); this.shut = new Set(); this.folds = new Map(); this.ver = 0; this.spots = new Map();
    this.rows = new Rows("review-diff"); this.tree = new Rows("review-tree"); this.sel = null; this.filter = "";
    this.composer = new Composer(() => this.handle.focus());
    this.commitScroll = ScrollHandle.new(); this.commitAt = 0;
    this.picker = new Branches(cx, { done: (cx, switched) => { this.picking = null; this.handle.focus(); if (switched) { this.dirty = this.dirtyFresh = 1; this.refresh(cx); } cx.notify(); }, pick: (name, cx) => this.setBase(name, cx) });
    this.watch = new Watch((_paths, cx) => { this.dirty ||= Date.now(); this.dirtyFresh = true; this.tick(cx); });
    this.gitWatch = new Watch((_paths, cx) => { this.dirty ||= Date.now(); this.tick(cx); });
    cx.timer.every(500, (cx) => this.tick(cx));
    cx.timer.every(100, (cx) => beat("changes", this, cx));
    cx.spawn(async (cx) => { for (;;) { const name = await nextCommand(); try { this.command(name, cx); } catch (e) { console.log(`review.${name}`, String(e), e.stack); } cx.notify(); } });
  }

  keyboard() { return this.handle.is_focused() || this.composer.typing || Boolean(this.inside || (this.picking && this.picker.handle.is_focused())); }
  focus() { if (visible("changes")) this.handle.focus(); }

  command(name, cx) {
    if (name === "focus") return this.focus();
    const [what, ...rest] = name.split(":"), arg = rest.join(":");
    if (what === "scope") this.setScope(arg, cx);
    else if (what === "base" || what === "switch") this.pick(what, cx);
    else if (what === "key") { const e = { keystroke: arg, key: arg.split("-").pop(), key_char: arg.length === 1 ? arg : undefined, modifiers: {} }; if (this.composer.on) this.composer.typing = true; if (this.picking) this.picker.key(e, cx); else this.keyDown(e, cx); }
    else if (what === "type") { if (this.picking) this.picker.type(arg, cx); else if (this.filtering) this.filter = arg; else this.composer.input.set_value(arg); }
  }

  spec() {
    const s = this.at ? this.top : null;
    return { kind: this.scope, ws: this.ws, ...(this.scope === "branch" ? { base: this.bases[s] ?? null } : this.scope === "commit" ? { sha: this.sha } : {}) };
  }
  get top() { return store.tops.get(`${this.at?.on ?? ""}|${this.at?.cwd}`) ?? this.at?.cwd; }

  /** Rereads when something changed, spaced by how long the last read took; every 20 s otherwise. Nothing while off screen. */
  tick(cx) {
    if (!visible("changes")) { this.away = true; return; }
    if (this.rows.moved()) cx.notify();
    const s = this.state, now = Date.now();
    if (!s || s.loading) return;
    const due = this.dirty ? s.loaded + Math.max(400, 4 * s.took) : s.loaded + 20000;
    if (this.away || now >= due) { this.away = false; this.refresh(cx); }
  }

  refresh(cx) {
    const at = this.at;
    if (!at?.cwd) return;
    if (this.state?.loading) { this.dirty ||= Date.now(); return; }
    const s = this.state, now = Date.now(), fresh = !s.freshAt || ((this.dirtyFresh || now - s.freshAt > 60000) && now >= s.freshAt + Math.max(800, 6 * s.freshTook));
    this.dirty = 0; if (fresh) this.dirtyFresh = false;
    cx.spawn(async (cx) => {
      await load(at, this.spec(), { fresh, drawn: () => cx.notify() });
      if (at !== this.at) return;
      const done = stateOf(at, this.spec());
      if (done.top && !at.on) { this.watch.set(done.top, cx); this.gitWatch.set(done.dir.startsWith(done.top + "/") ? null : done.dir, cx); }
      if (this.dirtyFresh) this.dirty ||= now;
      cx.notify();
    });
  }

  /** The state drawn now; a new folder or scope draws its last read at once and rereads. */
  follow(cx) {
    const at = location();
    if (this.at) Object.assign(this.at, { home: at.home, key: at.key });
    if (at.cwd !== this.at?.cwd || at.on !== this.at?.on) { this.at = at; this.sha = null; this.log = []; this.shownBase = null; if (this.scope === "commit") this.scope = "branch"; this.watch.set(null, cx); this.gitWatch.set(null, cx); }
    const s = stateOf(this.at, this.spec());
    if (s.key !== this.key) {
      if (this.key) this.spots.set(this.key, this.rows.offset);
      this.key = s.key; this.state = s; this.sel = null; this.picking = null; this.anchor = null; this.restore = this.spots.get(s.key) ?? 0;
      if (Date.now() - s.loaded > 2000) this.refresh(cx);
    }
    this.state = s;
    store.spec = this.scope === "commit" ? { kind: "work" } : this.spec();
    if (store.change) { this.goto = store.change.path; store.change = null; }
    return s;
  }

  setScope(kind, cx) { if (this.scope === kind) return; this.scope = kind; if (kind !== "commit") keep("scope", kind); cx.notify(); }
  setBase(name, cx) { if (name) this.bases[this.top] = name; else delete this.bases[this.top]; keep("bases", this.bases); this.scope = "branch"; keep("scope", "branch"); cx.notify(); }
  setCommit(sha, cx) { this.sha = sha; this.scope = sha ? "commit" : "branch"; this.commits = false; cx.notify(); }
  pick(mode, cx) { this.commits = false; this.picking = mode; const s = this.state; this.picker.open(mode, this.at, mode === "base" ? s.base ?? s.defaultBase : s.branch, cx); }
  set(name, value, cx) { this[name] = value; keep(name, value); this.ver++; cx.notify(); }

  // Folding and viewed marks.
  isViewed(f) { return this.viewed[`${this.top}/${f.path}`] === f.mark; }
  isShut(f) { return this.folds.get(f.path) ?? (this.isViewed(f) || f.auto); }
  fold(f, cx, to = !this.isShut(f)) {
    const row = this.list.find((r) => r.type === "file" && r.file === f), above = row && row.y < this.rows.offset;
    this.folds.set(f.path, to); this.ver++;
    if (to && above) this.goto = f.path;
    cx.notify();
  }
  foldAll(cx) { const to = this.state.files.some((f) => !this.isShut(f)); for (const f of this.state.files) this.folds.set(f.path, to); this.ver++; this.goto = this.current; cx.notify(); }
  view(f, cx) {
    const key = `${this.top}/${f.path}`, on = !this.isViewed(f);
    if (on) this.viewed[key] = f.mark; else delete this.viewed[key];
    const keys = Object.keys(this.viewed);
    for (const k of keys.slice(0, Math.max(0, keys.length - 1500))) delete this.viewed[k];
    keep("viewed", this.viewed);
    this.fold(f, cx, on);
  }

  // ---- rows

  cols(half) { const w = this.diffWidth() - 12; return Math.max(16, Math.floor(((half ? w / 2 - NUM - 24 : w - 2 * NUM - 24)) / this.char)); }
  diffWidth() { return this.width - (this.sideShown() && !this.narrow() ? this.sideW : 0); }
  narrow() { return this.width < 600; }
  sideShown() { return this.narrow() ? Boolean(this.over) : this.open ?? true; }
  setSide(on, cx) { if (this.narrow()) this.over = on; else { this.open = on; keep("side", on); } this.ver++; cx.notify(); }

  build(s) {
    const notes = commentsOf(this.top), on = this.composer.on;
    const memo = [s.key, s.ver, this.ver, this.width, this.sideW, this.sideShown(), this.char, notes.length, on ? `${on.path}|${on.key}` : ""].join("|");
    if (memo === this.memo) return this.list;
    const list = [], at = new Map(), half = this.split && this.diffWidth() > 640, cols = this.cols(half);
    this.half = half;
    const lines = (row) => { if (!this.wrap || row.text.length <= cols) return LINE; if (row.cols !== cols) { row.cols = cols; row.cuts = breaks(row.text, cols); } return (row.cuts.length + 1) * LINE; };
    let y = 0, count = 0, widest = 0;
    const add = (row, h) => { row.y = y; row.h = h; list.push(row); y += h; };
    const after = (f, row) => {
      const key = idOf(row);
      for (const c of notes) if (c.path === f.path && c.key === key && on?.editing !== c) add({ type: "note", comment: c, file: f }, 30);
      if (on?.path === f.path && on.key === key) add({ type: "composer" }, 136);
    };
    const line = (f, rows, row) => { at.set(`${f.path}|${idOf(row)}`, list.length); if (row.kind === " " && row.old !== undefined) at.set(`${f.path}|o${row.old}`, list.length); if (row.text.length > widest) widest = row.text.length; add({ type: "line", file: f, rows, row }, lines(row)); after(f, row); };
    const body = (f, rows) => {
      count += rows.length;
      if (!half) { for (const row of rows) line(f, rows, row); return; }
      for (const pair of (rows.pairs ??= split(rows))) {
        for (const r of [pair.left, pair.right]) if (r) { at.set(`${f.path}|${idOf(r)}`, list.length); if (r.text.length > widest) widest = r.text.length; }
        add({ type: "pair", file: f, rows, ...pair }, Math.max(pair.left ? lines(pair.left) : 0, pair.right ? lines(pair.right) : 0));
        if (pair.left && pair.left !== pair.right) after(f, pair.left);
        if (pair.right) after(f, pair.right);
      }
    };
    let total = 0;
    for (const f of s.files) {
      const size = f.add + f.del;
      total += size;
      f.auto = f.full ? false : size > BIG || LOCK.test(f.path) || total > ROWS;
      add({ type: "file", file: f }, HEAD);
      if (this.isShut(f)) continue;
      if (f.flag === "b") { if (PICTURE.test(f.path) && f.status !== "D" && !this.at.on) add({ type: "picture", file: f }, 240); else add({ type: "say", file: f, text: "Binary file" }, GAP); }
      else if (f.flag === "x") add({ type: "say", file: f, text: "A folder with its own repository, or a link" }, GAP);
      else if (f.flag === "g") add({ type: "big", file: f }, GAP + 6);
      else if (!f.hunks.length) add({ type: "say", file: f, text: f.status === "R" ? "Renamed, same text" : f.add + f.del ? "No text to show" : f.status === "?" || f.status === "A" ? "Empty file" : "Only the file mode changed" }, GAP);
      else if (count > ROWS) add({ type: "big", file: f, text: "Too many lines open at once: fold others first" }, GAP + 6);
      else {
        let end = 1;
        f.hunks.forEach((h, i) => { this.gap(f, i, end, h.next, h.old - h.next, h.context, add, (rows) => body(f, rows)); body(f, h.rows); end = h.next + h.nextN; });
        const last = f.hunks.at(-1);
        if (f.lines) this.gap(f, f.hunks.length, end, f.lines.length + 1, last.old + last.oldN - end, "", add, (rows) => body(f, rows));
      }
      add({ type: "pad" }, 10);
    }
    this.list = list; this.index = at; this.total = y + 24; this.widest = widest; this.memo = memo;
    return list;
  }

  /** The unchanged lines before hunk i: the ones opened, and a row that opens more. */
  gap(f, i, from, to, shift, context, add, body) {
    const hidden = to - from;
    if (hidden <= 0) return;
    const got = f.gaps.get(i) ?? { top: 0, bottom: 0 }, top = Math.min(got.top, hidden), bottom = Math.min(got.bottom, hidden - top);
    const rows = (a, b) => { const key = `${i}:${a}:${b}`; let r = (f.opened ??= new Map()).get(key); if (!r) f.opened.set(key, (r = f.lines.slice(a - 1, b - 1).map((text, k) => ({ kind: " ", old: a + k + shift, next: a + k, text })))); return r; };
    if (f.lines && top) body(rows(from, from + top));
    if (hidden > top + bottom) add({ type: "gap", file: f, i, hidden: hidden - top - bottom, context }, GAP);
    if (f.lines && bottom) body(rows(to - bottom, to));
  }

  widen(row, cx, all = false) {
    const f = row.file, s = this.state;
    const apply = () => { const got = f.gaps.get(row.i) ?? { top: 0, bottom: 0 }, rest = row.hidden; f.gaps.set(row.i, all || rest <= 40 ? { top: got.top + rest, bottom: got.bottom } : { top: got.top + (row.i ? 20 : 0), bottom: got.bottom + 20 }); this.ver++; cx.notify(); };
    if (f.lines) return apply();
    cx.spawn(async (cx) => {
      const text = await newSide(s, f).catch(() => null);
      if (text === null) return;
      f.lines = text.replace(/\n$/, "").split("\n").map((l) => l.replace(/\t/g, "    ").replace(/\r$/, ""));
      apply(); cx.notify();
    });
  }

  loadBig(f, cx) {
    if (f.reading) return;
    f.reading = true; cx.notify();
    cx.spawn(async (cx) => { try { await loadPatch(this.state, f); } catch (e) { f.error = String(e?.message ?? e); } f.reading = false; this.folds.set(f.path, false); this.ver++; cx.notify(); });
  }

  // ---- moving around

  jump(path, cx, where = "top") {
    this.current = path;
    const row = this.list.find((r) => r.type === "file" && r.file.path === path);
    if (row) this.rows.to(row.y, HEAD, where);
    cx.notify();
  }

  selected() {
    if (!this.sel) return null;
    const a = this.index.get(`${this.sel.path}|${this.sel.a}`), b = this.index.get(`${this.sel.path}|${this.sel.b}`);
    return a === undefined || b === undefined ? null : [Math.min(a, b), Math.max(a, b)];
  }
  rowAt(i, second = false) { const r = this.list[i]; return r?.type === "line" ? r.row : r?.type === "pair" ? (second ? r.right ?? r.left : r.right ?? r.left) : null; }

  move(by, cx, extend = false) {
    const list = this.list, now = this.selected();
    let i = this.sel ? this.index.get(`${this.sel.path}|${this.sel.b}`) ?? -1 : this.rows.at(list, this.rows.offset);
    for (let left = Math.abs(by); left > 0; left--) {
      let j = i + Math.sign(by);
      while (list[j] && !this.rowAt(j)) j += Math.sign(by);
      if (!list[j] || (extend && now && list[j].file.path !== this.sel.path)) break;
      i = j;
    }
    const row = this.rowAt(i);
    if (!row) return;
    const key = idOf(row), path = list[i].file.path;
    this.sel = extend && this.sel ? { ...this.sel, b: key } : { path, a: key, b: key };
    this.current = path;
    this.rows.to(list[i].y - HEAD, list[i].h + HEAD); cx.notify();
  }

  step(by, cx) {
    const files = this.shownFiles(), i = files.findIndex((f) => f.path === this.current);
    const next = files[Math.max(0, Math.min(files.length - 1, i + by))];
    if (next) { this.sel = null; this.jump(next.path, cx); }
  }

  /** The selected rows of one file as a place: working tree lines, else (only removed lines) the old side's. */
  place() {
    const r = this.selected();
    if (!r) return null;
    const rows = [], path = this.sel.path;
    for (let i = r[0]; i <= r[1]; i++) { const x = this.list[i]; if (x.file?.path !== path) continue; if (x.type === "line") rows.push(x.row); else if (x.type === "pair") rows.push(...new Set([x.left, x.right].filter(Boolean))); }
    const next = rows.map((x) => x.next).filter(Boolean), old = rows.map((x) => x.old).filter(Boolean), nums = next.length ? next : old;
    if (!nums.length) return null;
    const a = Math.min(...nums), b = Math.max(...nums), last = this.rowAt(r[1]);
    return { path, lines: a === b ? String(a) : `${a}-${b}`, line: a, removed: !next.length, side: this.scope === "branch" ? this.state.base : "HEAD", key: idOf(last), rows };
  }
  comment(cx) {
    const p = this.place();
    if (!p) { this.composer.note = { text: "Pick a line first (j/k or click)" }; return cx.notify(); }
    const { rows, line, ...at } = p;
    this.composer.open({ top: this.top, ...at }, cx);
  }
  showComment(c, cx) {
    this.composer.open({ top: this.top, path: c.path, lines: c.lines, key: c.key, removed: c.removed }, cx, c);
    if (c.path) { this.folds.set(c.path, false); this.ver++; const i = this.index.get(`${c.path}|${c.key}`); if (i !== undefined) this.rows.to(this.list[i].y, 160, "center"); }
  }
  copy(cx) { const p = this.place(); if (p) { cx.write_to_clipboard(p.rows.map((r) => r.text).join("\n")); this.composer.note = { text: `Copied ${plural(p.rows.length, "line")}` }; cx.notify(); } }
  openHere(path, cx) { const p = this.sel?.path === path ? this.place() : null; openFile(`${this.top}/${path}`, { on: this.at.on, line: p && !p.removed ? p.line : this.state.files.find((f) => f.path === path)?.hunks[0]?.rows.find((r) => r.kind === "+")?.next ?? null }); cx.notify(); }
  about() { const s = this.state; return this.scope === "branch" ? `my changes on ${s.branch || s.detached} vs ${s.base}` : this.scope === "commit" ? `commit ${this.sha.slice(0, 9)}` : "my uncommitted changes"; }

  keyDown(e, cx) {
    if (!this.list) return;
    if (this.help) { this.help = false; cx.stop_propagation?.(); return cx.notify(); }
    if (this.composer.key(e, cx)) { cx.stop_propagation?.(); return cx.notify(); }
    if (this.composer.typing || this.picking) return;
    if (this.filtering) {
      const m = e.modifiers ?? {};
      if (e.key === "escape") { this.filtering = false; this.filter = ""; } else if (e.key === "enter") { this.filtering = false; const f = this.shownFiles()[0]; if (f) { this.over = false; this.jump(f.path, cx); } }
      else if (e.key === "backspace") this.filter = m.platform || m.alt ? "" : this.filter.slice(0, -1);
      else if (e.key_char && !m.control && !m.platform) this.filter += e.key_char; else return;
      cx.stop_propagation?.(); return cx.notify();
    }
    if (this.commits) {
      const list = [null, ...(this.log ?? []).map((c) => c.sha)], by = { j: 1, down: 1, k: -1, up: -1 }[e.keystroke];
      if (by) { this.commitAt = Math.max(0, Math.min(list.length - 1, this.commitAt + by)); this.commitScroll.scroll_to_item(this.commitAt); cx.stop_propagation?.(); return cx.notify(); }
      if (e.keystroke === "enter") { this.setCommit(list[this.commitAt], cx); return cx.stop_propagation?.(); }
    }
    if (e.key_char === "?") { this.help = true; cx.stop_propagation?.(); return cx.notify(); }
    const cur = () => this.state.files.find((f) => f.path === (this.sel?.path ?? this.current)), page = Math.floor(this.rows.view / LINE / 2);
    const act = {
      j: () => this.move(1, cx), down: () => this.move(1, cx), k: () => this.move(-1, cx), up: () => this.move(-1, cx),
      "shift-j": () => this.move(1, cx, true), "shift-down": () => this.move(1, cx, true), "shift-k": () => this.move(-1, cx, true), "shift-up": () => this.move(-1, cx, true),
      "ctrl-d": () => this.move(page, cx), "ctrl-u": () => this.move(-page, cx), pagedown: () => this.move(2 * page, cx), pageup: () => this.move(-2 * page, cx),
      n: () => this.step(1, cx), "]": () => this.step(1, cx), p: () => this.step(-1, cx), "[": () => this.step(-1, cx),
      g: () => { this.rows.to(0, 1, "top"); this.sel = null; }, "shift-g": () => this.rows.to(this.total, 1, "top"),
      c: () => this.comment(cx), enter: () => { const f = cur(); if (f && !this.sel) this.fold(f, cx); else this.comment(cx); }, y: () => this.copy(cx), s: () => this.composer.send(this.top, this.about(), cx),
      v: () => { const f = cur(); if (f) { this.view(f, cx); this.step(1, cx); } }, x: () => { const f = cur(); if (f) this.fold(f, cx); }, "shift-x": () => this.foldAll(cx),
      o: () => { const f = cur(); if (f && f.status !== "D") this.openHere(f.path, cx); }, f: () => zoom(),
      t: () => this.setSide(!this.sideShown(), cx), "/": () => { this.setSide(true, cx); this.filtering = true; this.filter = ""; },
      w: () => this.set("wrap", !this.wrap, cx), u: () => this.set("split", !this.split, cx), i: () => this.set("ws", !this.ws, cx),
      b: () => this.pick("base", cx), "shift-b": () => this.pick("switch", cx), tab: () => this.setScope(this.scope === "work" ? "branch" : "work", cx), r: () => { this.dirtyFresh = true; this.refresh(cx); },
      l: () => { if (this.scope === "work") return false; this.commits = !this.commits; this.picking = null; this.commitAt = Math.max(0, (this.log ?? []).findIndex((c) => c.sha === this.sha) + 1); }, "shift-c": () => this.composer.list(this.top, cx), q: () => run("review.changes"),
      escape: () => { if (this.commits) this.commits = false; else if (this.filter) this.filter = ""; else if (this.sel) this.sel = null; else if (this.at.home) pin(this.at, null); else return false; },
    }[e.keystroke];
    if (!act || act() === false) return;
    cx.stop_propagation?.(); cx.notify();
  }

  // ---- drawing

  shot(f, t) {
    const [src] = pictures([`${this.top}/${f.path}`], this.cx);
    return div().h_full().p(12).flex().items_center().justify_center().child(src ? image(src).size_full() : div().text_color(t.dim).child(src === null ? "Can't show this picture" : ""));
  }

  code(row, rows, f, t, cols) {
    const colors = ink(t), hot = (row.kind === "+" ? t.ansi2 : t.ansi1) + "48";
    const paint = (toks) => painted(toks, colors, LINE, hot);
    const toks = tokensOf(row, rows, f.path);
    return this.wrap && row.text.length > cols ? v_flex().children(wrap(toks, row.cuts).map(paint)) : paint(toks);
  }
  number(n, sel, t) { return div().w(NUM).h(LINE).flex_none().flex().items_center().justify_end().pr(8).text_size(11).text_color(sel ? t.accent : t.dim).child(n === undefined ? "" : String(n)); }
  lineEvents(el, item, row, cx0) {
    const path = item.file.path, key = idOf(row);
    return el
      .on_mouse_down("left", (e, cx) => { if (this.composer.typing) return; const same = e.modifiers?.shift && this.sel?.path === path; this.sel = same ? { ...this.sel, b: key } : { path, a: key, b: key }; this.current = path; this.pulling = path; this.handle.focus(); cx.notify(); })
      .on_mouse_move((e, cx) => { if (this.pulling !== path || e.pressed_button !== "left" || this.sel?.b === key) return; this.sel = { ...this.sel, b: key }; cx.notify(); });
  }
  gutter(el, id) {
    const t = theme();
    return el.id(id).cursor_pointer().hover((s) => s.bg(t.accent + "55")).tooltip("Comment (drag for more lines)").on_mouse_up("left", (_e, cx) => { if (this.pulling && this.sel) { this.pulling = null; this.comment(cx); } });
  }

  row(item, i, t, sel, cols) {
    const f = item.file;
    if (item.type === "file") return this.fileHead(f, t, false);
    if (item.type === "pad") return div();
    if (item.type === "say") return h_flex().px(14).items_center().text_size(12).text_color(t.dim).child(item.text);
    if (item.type === "picture") return this.shot(f, t);
    if (item.type === "big") return h_flex().id(`big-${f.path}`).px(14).gap(8).items_center().text_size(12).text_color(t.muted).when(!item.text, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.loadBig(f, cx)))
      .child(item.text ?? (f.error ? `Couldn't load it: ${f.error}` : f.reading ? "Loading the diff…" : `Large diff${f.add + f.del ? `, ${plural(f.add + f.del, "changed line")}` : ""}. Click to load it.`));
    if (item.type === "composer") { this.composer.font = settings().ui_font_family ?? "Inter"; return div().px(10).py(6).child(this.composer.draw(t)); }
    if (item.type === "note") return h_flex().id(`note-${i}`).px(10).py(3).child(h_flex().size_full().px(10).gap(8).items_center().rounded(6).bg(t.accent + "1f").cursor_pointer().hover((s) => s.bg(t.accent + "38")).on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.showComment(item.comment, cx); })
      .font_family(settings().ui_font_family ?? "Inter").text_size(12).child(svg(OWN("comment")).size(12).flex_none().text_color(t.accent)).child(div().flex_1().min_w(0).truncate().child(item.comment.text.replace(/\n/g, " "))));
    if (item.type === "gap") return h_flex().id(`gap-${f.path}-${item.i}`).items_center().gap(8).bg(t.accent + "0d").text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.accent + "24").text_color(t.foreground)).on_click((e, cx) => this.widen(item, cx, Boolean(e.modifiers?.shift)))
      .child(div().w(2 * NUM).flex_none().flex().justify_center().child(svg(OWN("unfold")).size(12).text_color(t.accent))).child(div().flex_none().child(plural(item.hidden, "unchanged line"))).child(div().flex_1().min_w(0).truncate().font_family(mono()).child(item.context));
    const on = Boolean(sel) && i >= sel[0] && i <= sel[1] && f.path === this.sel.path;
    if (item.type === "line") {
      const { row } = item, c = row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : null;
      return this.lineEvents(h_flex().id(`l-${i}`).items_start().when(Boolean(c), (e) => e.bg(c + "1a")).when(on, (e) => e.bg(t.accent + "33")), item, row)
        .child(div().w(3).self_stretch().flex_none().when(Boolean(c), (e) => e.bg(row.dirty && this.scope === "branch" ? t.working : c)))
        .child(this.gutter(h_flex().self_stretch().items_start().flex_none(), `g-${i}`).child(this.number(row.old, on, t)).child(this.number(row.next, on, t)))
        .child(div().w(14).h(LINE).flex_none().flex().items_center().text_color(c ?? t.dim).child(row.kind === "-" ? "−" : row.kind.trim()))
        .child(div().flex_1().min_w(0).overflow_hidden().child(this.code(row, item.rows, f, t, cols)));
    }
    const cell = (row, right) => {
      const c = !row ? null : row.kind === "+" ? t.ansi2 : row.kind === "-" ? t.ansi1 : null;
      const el = h_flex().id(`p-${i}-${right}`).flex_1().min_w(0).self_stretch().items_start().when(right, (e) => e.border_l(1).border_color(t.border)).when(Boolean(c), (e) => e.bg(c + "1a")).when(!row, (e) => e.bg(t.raised + "55"));
      if (!row) return el;
      return this.lineEvents(el.when(on, (e) => e.bg(t.accent + "33")), item, row)
        .child(div().w(3).self_stretch().flex_none().when(Boolean(c), (e) => e.bg(row.dirty && this.scope === "branch" ? t.working : c)))
        .child(this.gutter(h_flex().self_stretch().items_start().flex_none(), `g-${i}-${right}`).child(this.number(right ? row.next : row.old, on, t)))
        .child(div().flex_1().min_w(0).overflow_hidden().child(this.code(row, item.rows, f, t, cols)));
    };
    return h_flex().items_stretch().child(cell(item.left, false)).child(cell(item.right, true));
  }

  fileHead(f, t, stuck) {
    const shut = this.isShut(f), seen = this.isViewed(f), dir = folder(f.path), n = commentsOf(this.top).filter((c) => c.path === f.path).length;
    return h_flex().id(`file-${stuck ? "s-" : ""}${f.path}`).h(HEAD).w(this.diffWidth() - 2).left(0).px(8).gap(7).items_center().bg(t.surface ?? t.raised).border_b(1).border_color(t.border).when(!stuck, (e) => e.border_t(1)).when(stuck, (e) => e.shadow_md())
      .font_family(settings().ui_font_family ?? "Inter").text_size(12.5).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.current = f.path; this.fold(f, cx); })
      .child(svg(ICON(shut ? "chevron-right" : "chevron-down")).size(12).flex_none().text_color(t.dim))
      .child(fileIcon(f.path, t))
      .child(h_flex().flex_1().min_w(0).items_center()
        .child(div().flex_initial().min_w(0).truncate().text_color(t.dim).child(dir ? `${dir}/` : ""))
        .child(div().id(`open-${stuck}-${f.path}`).flex_none().max_w(this.diffWidth() * 0.55).truncate().text_color(seen ? t.muted : t.foreground).font_medium().when(f.status !== "D", (e) => e.hover((s) => s.text_color(t.accent)).tooltip("Open in Files (o)").on_click((_e, cx) => { cx.stop_propagation(); this.openHere(f.path, cx); })).child(base(f.path)))
        .when(f.status === "R", (e) => e.child(div().pl(8).flex_initial().min_w(0).truncate().text_size(11).text_color(t.dim).child(`from ${folder(f.old) === dir ? base(f.old) : f.old}`))))
      .when(n > 0, (e) => e.child(h_flex().flex_none().gap(3).items_center().text_size(11).text_color(t.accent).child(svg(OWN("comment")).size(12)).child(String(n))))
      .when(f.status !== "M", (e) => e.child(div().flex_none().text_size(11).text_color(tone(f.status, t)).child(STATUS[f.status] ?? "")))
      .child(counts(t, f.add, f.del))
      .child(tool(t, `copy-${stuck}-${f.path}`, OWN("copy"), "Copy path", false, (_e, cx) => { cx.write_to_clipboard(f.path); this.composer.note = { text: `Copied ${f.path}` }; cx.notify(); }, 13))
      .child(h_flex().id(`view-${stuck}-${f.path}`).h(22).px(5).gap(5).flex_none().items_center().rounded(5).text_size(11.5).text_color(seen ? t.foreground : t.muted).hover((s) => s.bg(t.hover)).tooltip("Viewed: folds it until it changes again (v)").on_click((_e, cx) => { cx.stop_propagation(); this.view(f, cx); })
        .child(svg(OWN(seen ? "boxed" : "box")).size(14).text_color(seen ? t.accent : t.dim)).when(this.diffWidth() > 460, (e) => e.child("Viewed")));
  }

  shownFiles() { const q = this.filter.toLowerCase(); return q ? this.state.files.filter((f) => f.path.toLowerCase().includes(q)) : this.state.files; }

  /** The file tree's rows: folders with a single folder in them share a row. */
  treeRows() {
    const files = this.shownFiles(), memo = `${this.state.key}|${this.state.ver}|${this.filter}|${[...this.shut].join("|")}`;
    if (memo === this.treeMemo) return this.treeList;
    const root = { dirs: new Map(), files: [] };
    for (const f of files) { let node = root; for (const part of folder(f.path).split("/").filter(Boolean)) { if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [], n: 0 }); node = node.dirs.get(part); node.n++; } node.files.push(f); }
    const out = [];
    const walk = (node, path, depth) => {
      for (let [name, child] of node.dirs) {
        let full = path ? `${path}/${name}` : name;
        while (!child.files.length && child.dirs.size === 1) { const [next, only] = [...child.dirs][0]; name += `/${next}`; full += `/${next}`; child = only; }
        out.push({ dir: full, name, depth, n: child.n });
        if (!this.shut.has(full)) walk(child, full, depth + 1);
      }
      for (const file of node.files) out.push({ file, depth });
    };
    walk(root, "", 0);
    out.forEach((r, i) => { r.y = i * 26; r.h = 26; });
    this.treeMemo = memo; this.treeList = out;
    return out;
  }

  sidebar(t, narrow) {
    const s = this.state, rows = this.treeRows(), seen = s.files.filter((f) => this.isViewed(f)).length;
    const row = (r) => r.dir !== undefined
      ? h_flex().id(`dir-${r.dir}`).pl(8 + r.depth * 12).pr(8).gap(5).items_center().rounded(5).cursor_pointer().text_color(t.muted).text_size(12).hover((e) => e.bg(t.hover)).on_click((_e, cx) => { if (this.shut.has(r.dir)) this.shut.delete(r.dir); else this.shut.add(r.dir); cx.notify(); })
        .child(svg(ICON(this.shut.has(r.dir) ? "chevron-right" : "chevron-down")).size(11).flex_none().text_color(t.dim)).child(div().flex_1().min_w(0).truncate().child(r.name)).when(this.shut.has(r.dir), (e) => e.child(div().text_size(11).text_color(t.dim).child(String(r.n))))
      : h_flex().id(`tree-${r.file.path}`).pl(8 + r.depth * 12).pr(8).gap(6).items_center().rounded(5).cursor_pointer().text_size(12.5).when(this.current === r.file.path, (e) => e.bg(t.selected)).hover((e) => e.bg(t.hover)).tooltip(r.file.path)
        .on_click((_e, cx) => { this.over = false; this.sel = null; if (this.isShut(r.file) && !this.isViewed(r.file)) { this.folds.set(r.file.path, false); this.ver++; } this.goto = r.file.path; this.handle.focus(); cx.notify(); })
        .child(fileIcon(r.file.path, t, 13)).child(div().flex_1().min_w(0).truncate().text_color(this.isViewed(r.file) ? t.dim : t.foreground).child(base(r.file.path))).child(counts(t, r.file.add, r.file.del, 10.5))
        .child(div().w(9).flex_none().text_center().text_size(10.5).font_medium().text_color(tone(r.file.status, t)).child(letter(r.file.status)));
    return v_flex().size_full()
      .child(h_flex().h(32).flex_none().px(10).gap(7).items_center().text_size(12).child(svg(ICON("search")).size(12).flex_none().text_color(t.dim))
        .child(h_flex().id("tree-filter").flex_1().min_w(0).h_full().items_center().cursor_text().on_click((_e, cx) => { this.filtering = true; this.handle.focus(); cx.notify(); })
          .when(Boolean(this.filter), (e) => e.child(div().truncate().child(this.filter))).when(Boolean(this.filtering), (e) => e.child(div().w(1).h(14).bg(t.accent))).when(!this.filter && !this.filtering, (e) => e.child(div().text_color(t.dim).child("Filter files"))))
        .when(seen > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(`${seen}/${s.files.length} viewed`))))
      .child(div().flex_1().min_h(0).px(4).child(this.tree.draw(rows, rows.length * 26 + 8, row)));
  }

  header(t, s) {
    const add = s.files.reduce((n, f) => n + f.add, 0), del = s.files.reduce((n, f) => n + f.del, 0), folded = s.files.length > 0 && s.files.every((f) => this.isShut(f)), roomy = this.width > 440;
    return h_flex().h(40).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
      .child(segments(t, "scope", [["work", "Uncommitted"], ["branch", "Branch"]], this.scope === "commit" ? "branch" : this.scope, (k, cx) => this.setScope(k, cx)))
      .child(div().flex_1())
      .child(counts(t, add, del, 11.5)).child(div().w(4))
      .when(roomy, (e) => e.child(tool(t, "fold-all", OWN(folded ? "unfold" : "fold"), folded ? "Unfold all files (⇧X)" : "Fold all files (⇧X)", false, (_e, cx) => this.foldAll(cx)))
        .child(tool(t, "ws", OWN("space"), "Ignore whitespace (i)", this.ws, (_e, cx) => this.set("ws", !this.ws, cx))).child(tool(t, "wrap", OWN("wrap"), "Wrap long lines (w)", this.wrap, (_e, cx) => this.set("wrap", !this.wrap, cx))))
      .child(tool(t, "split", OWN("split"), this.split && this.diffWidth() <= 640 ? "Side by side (u): needs a wider panel" : "Side by side (u)", this.split, (_e, cx) => this.set("split", !this.split, cx)))
      .child(tool(t, "tree", OWN("tree"), "File tree (t)", this.sideShown(), (_e, cx) => this.setSide(!this.sideShown(), cx)))
      .child(stretchButton(t, "stretch"));
  }

  /** The branch, what it is compared with, and which commits. */
  subheader(t, s) {
    const chip = (id, icon, text, tip, on, click) => h_flex().id(id).h(22).px(6).gap(5).flex_initial().min_w(0).items_center().rounded(5).cursor_pointer().text_color(t.foreground).when(on, (e) => e.bg(t.selected)).hover((x) => x.bg(t.hover)).tooltip(tip).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => click(cx))
      .when(Boolean(icon), (e) => e.child(svg(icon).size(12).flex_none().text_color(t.muted))).child(div().min_w(0).truncate().child(text)).child(svg(ICON("chevron-down")).size(10).flex_none().text_color(t.dim));
    const picker = (mode, trigger) => Popup.new(`pick-${mode}`, trigger).anchor("top_left").when(this.picking === mode, (e) => e.content(div().mt(4).child(this.picker.draw(t, this.width))));
    if (this.scope === "branch" && s.loaded) this.shownBase = s.base ?? s.defaultBase;
    if (s.commits?.length && this.scope === "branch") this.log = s.commits; else if (this.scope === "branch" && s.loaded) this.log = [];
    const commit = this.scope === "commit" ? s.commit : null, branch = this.scope !== "work", list = this.log ?? [];
    return h_flex().h(32).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border).text_size(12).text_color(t.dim)
      .child(picker("switch", chip("switch", ICON("branch"), s.branch || s.detached || "…", `${this.top}\nSwitch branch (⇧B)`, this.picking === "switch", (cx) => (this.picking === "switch" ? this.picker.done(cx) : this.pick("switch", cx)))))
      .when(branch, (e) => e.child(div().flex_none().px(2).child("vs")).child(picker("base", chip("base", null, s.base ?? this.bases[this.top] ?? s.defaultBase ?? this.shownBase ?? "pick a branch", "Compare with another branch (b)", this.picking === "base", (cx) => (this.picking === "base" ? this.picker.done(cx) : this.pick("base", cx))))))
      .when(Boolean(this.at.home), (e) => e.child(elsewhere(t, this.at, "worktree")))
      .child(div().flex_1())
      .when(branch, (e) => e.child(Popup.new("pick-commit", chip("commits", OWN("commit"), commit ? commit[3] : plural(list.length, "commit"), "Show one commit (l)", this.commits, (cx) => { this.commits = !this.commits; this.commitAt = Math.max(0, list.findIndex((c) => c.sha === this.sha) + 1); this.picking = null; cx.notify(); })).anchor("top_right").when(Boolean(this.commits), (e) => e.content(this.commitList(t, list)))))
      .when(!branch, (e) => e.child(div().flex_none().child(s.loaded ? plural(s.files.length, "file") : "")))
      .when(Boolean(s.loading) && !s.loaded, (e) => e.child(svg(ICON("spinner")).size(12).flex_none().spin(900)));
  }
  commitList(t, list) {
    const at = [null, ...list.map((c) => c.sha)][this.commitAt];
    const row = (sha, title, note) => h_flex().id(`commit-${sha}`).h(28).flex_none().px(10).gap(8).items_center().rounded(6).cursor_pointer().text_size(12.5).when((this.scope === "commit" ? this.sha : null) === sha, (e) => e.text_color(t.accent)).when(at === sha, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.setCommit(sha, cx))
      .child(div().flex_1().min_w(0).truncate().child(title)).child(div().flex_none().text_size(11).text_color(t.dim).child(note));
    return v_flex().id("commit-list").mt(4).w(Math.min(420, this.width - 20)).max_h(380).overflow_y_scroll().track_scroll(this.commitScroll).p(4).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg().text_color(t.foreground).on_mouse_down_out((_e, cx) => { this.commits = false; cx.notify(); })
      .child(row(null, "All changes", "commits and uncommitted")).children(list.map((c) => row(c.sha, c.title, `${c.sha.slice(0, 7)} · ${ago(c.at)}`)));
  }

  render(cx) {
    this.cx = cx;
    const s = this.follow(cx), t = theme(), list = this.build(s), sel = this.selected(), cols = this.cols(this.half), narrow = this.narrow(), sideOn = this.sideShown();
    // Rows above the screen changed height (a refresh, a fold): keep the row the person reads where it was.
    if (this.anchor && this.anchor.ver !== `${s.ver}` && this.anchor.key === s.key && !this.goto && this.rows.offset > 0) {
      const now = this.index.get(this.anchor.id);
      if (now !== undefined && Math.abs(list[now].y - this.anchor.y) > 1) this.rows.to(list[now].y + this.rows.offset - this.anchor.y, this.rows.view, "top");
    }
    this.rows.total = this.total;
    if (this.restore != null && s.loaded) { this.rows.to(this.restore, 1, "top"); this.restore = null; }
    if (this.goto) { const path = this.goto; this.goto = null; this.jump(path, cx); }
    const drawn = this.rows.draw(list, this.total, (r, i) => this.row(r, i, t, sel, cols), {
      width: this.wrap || this.half ? null : Math.max(this.diffWidth() - 2, this.widest * this.char + 2 * NUM + 40),
      wheel: () => this.topFile(list)?.file !== this.stuck,
    });
    const head = this.topFile(list, this.rows.from); this.stuck = head?.file;
    if (head && !this.sel && !this.jumped) this.current = head.file.path;
    this.jumped = false;
    const first = list.length ? this.rows.at(list, this.rows.from) : -1;
    for (let i = first; i >= 0 && i < list.length && i < first + 80; i++) { const row = this.rowAt(i); if (row) { this.anchor = { key: s.key, ver: `${s.ver}`, id: `${list[i].file.path}|${idOf(row)}`, y: list[i].y }; break; } }
    const blank = s.norepo ? empty(t, OWN("diff"), "Not a git repository", "Changes shows the focused pane's repository.") : s.error && !s.files.length ? empty(t, OWN("diff"), s.error, this.scope === "branch" ? "Pick another branch to compare with above." : null)
      : !s.loaded ? empty(t, ICON("spinner"), "Reading changes…") : !s.files.length ? empty(t, ICON("circle-check"), this.scope === "work" ? "Nothing uncommitted" : "No changes on this branch", this.scope === "work" ? "Branch shows everything since it left its base." : null) : null;
    const root = v_flex().id("changes").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_mouse_down("left", () => { if (!this.composer.typing) this.handle.focus(); })
      .on_key_down((e, cx) => this.keyDown(e, cx))
      .on_size_change((size, cx) => { const w = size.width / settings().zoom; if (Math.abs(w - this.width) >= 1) { this.width = w; cx.notify(); } })
      .on_window_mouse_up("left", () => { this.pulling = null; });
    return dragging(root, this, () => keep("sideWidth", this.sideW))
      .child(div().absolute().top(-100).left(0).id("char").font_family(mono()).text_size(FONT).whitespace_nowrap().on_size_change((size, cx) => { const w = size.width / settings().zoom / 100; if (w > 3 && Math.abs(w - this.char) > 0.01) { this.char = w; cx.notify(); } }).child("0".repeat(100)))
      .child(this.header(t, s))
      .when(!s.norepo, (e) => e.child(this.subheader(t, s)))
      .child(blank ? div().flex_1().min_h(0).child(blank) : narrow && sideOn ? div().flex_1().min_h(0).child(this.sidebar(t, true))
        : h_flex().flex_1().min_h(0).items_stretch()
          .child(div().flex_1().min_w(0).h_full().relative().overflow_hidden().font_family(mono()).text_size(FONT)
            .child(drawn)
            .when(Boolean(head) && this.rows.from > (head?.y ?? 0) + 1, (e) => e.child(div().absolute().top(0).left(0).right(0).child(this.fileHead(head.file, t, true)))))
          .when(sideOn, (e) => e.child(side(t, this, "side-resize", this.sidebar(t, false)))))
      .children([this.composer.on && !this.composer.on.path ? div().p(8).child(this.composer.draw(t)) : null, this.composer.bar(t, this.top, this.about(), (c, cx) => this.showComment(c, cx)), this.help ? helpSheet(t, HELP, this.width > 700, (cx) => { this.help = false; cx.notify(); }) : null].filter(Boolean))
      .child(outline(t, this));
  }
  /** The file the top of the screen is in. */
  topFile(list, y = this.rows.offset) { let i = list.length ? this.rows.at(list, y) : -1; while (i >= 0 && list[i].type !== "file") i--; return list[i] ?? null; }
}
