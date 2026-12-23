// Quick open: changed files and the ones the agent touched last, any file by name, "/text" for a search inside files.
// A trailing :12 opens at a line.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, home, props, run, theme } from "herdr";
import { load, openFile, read, stateOf, store } from "./repo.js";
import { ICON, Rows, base, fileIcon, folder, hitsIn, letter, lit, mono, tone } from "./ui.js";

const ROW = 38, HEAD = 26;
const place = (text, q) => { const i = text.toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? null : Array.from(q, (_c, k) => i + k); };

export class Pick {
  constructor(cx) {
    this.at = props().at ?? {}; this.id = store.picker = props().overlay; this.held = props().held;
    this.handle = cx.focus_handle(); this.rows = new Rows("pick-rows");
    this.query = props().query ?? ""; this.index = 0; this.touched = []; this.found = null; this.ver = 0;
    this.handle.focus();
    if (!this.at.cwd) return;
    cx.spawn(async (cx) => {
      const again = () => { this.ver++; cx.notify(); };
      await Promise.all([
        load(this.at, { kind: "work" }, { drawn: again }).catch((e) => { this.error = String(e?.message ?? e); }),
        read({ ...this.at, cwd: this.at.home ?? this.at.cwd }, "touched", "30").then((r) => { this.touched = (r.files?.[0]?.[0] ?? "").split("\n").filter(Boolean); }).catch(() => {}),
      ]);
      again();
    });
    if (this.query) this.type(this.query, cx);
  }
  gone() { if (store.picker === this.id) store.picker = null; if (this.held && !this.went) run("review.prefix"); }
  get top() { return store.tops.get(`${this.at.on ?? ""}|${this.at.cwd}`) ?? this.at.cwd; }

  type(text, cx) {
    this.query = text; this.index = 0; this.ver++; this.rows.to(0, 1, "top"); cx.notify();
    const wanted = () => { const inside = this.query[0] === "/"; return { inside, q: inside ? this.query.slice(1) : this.query.replace(/:\d+$/, "").trim() }; };
    if (!wanted().q) { this.found = null; return; }
    if (this.searching) return;
    this.searching = true;
    cx.spawn(async (cx) => {
      let done;
      try {
        while (done !== this.query) {
          if (wanted().inside) { await cx.sleep(200); if (wanted().q.length < 3) break; }
          done = this.query;
          const { inside, q } = wanted();
          if (!q) break;
          const r = await read({ cwd: this.top, on: this.at.on }, inside ? "grep" : "find", q, "120");
          this.found = { inside, q, list: inside ? (r.lines?.[0]?.[0] ?? "").split("\n").filter(Boolean).map((l) => { const [path, line, ...text] = l.split("\t"); return { path, line: +line, text: text.join("\t") }; }) : (r.files?.[0]?.[0] ?? "").split("\n").filter(Boolean).map((path) => ({ path })) };
          this.ver++; cx.notify();
        }
      } catch (e) { this.error = String(e?.message ?? e); } finally { this.searching = false; cx.notify(); }
    });
  }

  list() {
    const s = stateOf(this.at, { kind: "work" }), memo = `${this.ver}|${s.ver}`;
    if (memo === this.memo) return this.items;
    const inside = this.query[0] === "/", q = inside ? this.query.slice(1) : this.query.replace(/:\d+$/, "").trim(), words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const out = [], seen = new Set(), section = (head, list) => { if (list.length) out.push({ head }, ...list); };
    const fits = (path) => words.every((w) => path.toLowerCase().includes(w)), once = (x) => !seen.has(x.path) && seen.add(x.path);
    if (inside) section(q.length < 3 ? "Type three letters or more" : "In files", q.length < 3 ? [] : this.found?.inside ? this.found.list : []);
    else {
      section("Agent's files", this.touched.map((p) => ({ path: p.startsWith(this.top + "/") ? p.slice(this.top.length + 1) : p })).filter((x) => fits(x.path) && once(x)).slice(0, q ? 8 : 12));
      section("Changed", s.files.filter((f) => f.status !== "D").map((f) => ({ path: f.path })).filter((x) => fits(x.path) && once(x)).slice(0, q ? 8 : 60));
      if (q) section("Files", (this.found && !this.found.inside ? this.found.list : []).filter(once));
    }
    const status = new Map(s.files.map((f) => [f.path, f.status]));
    let y = 0;
    for (const x of out) { x.y = y; x.h = x.head ? HEAD : ROW; y += x.h; x.status = status.get(x.path); x.hits = !q || !x.path ? null : x.text === undefined ? hitsIn(base(x.path), q) : place(x.text, q); }
    this.total = y; this.items = out; this.memo = memo;
    if (!out[this.index]?.path) this.index = Math.max(0, out.findIndex((x) => x.path));
    return out;
  }

  choose(x) {
    if (!x?.path) return;
    const line = x.line ?? (+(/:(\d+)$/.exec(this.query)?.[1] ?? 0) || null);
    this.went = true; closeOverlay(this.id);
    openFile(x.path[0] === "/" ? x.path : `${this.top}/${x.path}`, { line, on: this.at.on });
  }

  key(e, cx) {
    const m = e.modifiers ?? {}, list = this.list();
    const step = (by) => { let i = this.index + by; while (list[i] && !list[i].path) i += by; if (list[i]) { this.index = i; this.rows.to(list[i].y, ROW); } else if (by < 0) this.rows.to(0, 1, "top"); cx.notify(); };
    if (e.key === "down" || (m.control && (e.key === "n" || e.key === "j"))) step(1);
    else if (e.key === "up" || (m.control && (e.key === "p" || e.key === "k"))) step(-1);
    else if (e.key === "enter") this.choose(list[this.index]);
    else if (e.key === "escape") { if (this.query) this.type("", cx); else closeOverlay(this.id); }
    else if (e.key === "backspace") this.type(m.platform || m.alt ? "" : this.query.slice(0, -1), cx);
    else if (m.platform && e.key === "v") this.type(this.query + (cx.read_from_clipboard() ?? "").split("\n")[0].trim(), cx);
    else if (e.key_char && !m.control && !m.platform) this.type(this.query + e.key_char, cx);
    else return;
    cx.stop_propagation?.();
  }

  render() {
    const t = theme(), list = this.list(), near = (path) => (path.startsWith(home() + "/") ? `~${path.slice(home().length)}` : path);
    const row = (x, i) => {
      if (x.head) return h_flex().px(10).pt(4).items_center().text_size(11).text_color(t.dim).child(x.head);
      return h_flex().id(`pick-${i}`).px(10).gap(9).items_center().rounded(6).cursor_pointer().when(i === this.index, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click(() => this.choose(x))
        .child(fileIcon(x.path, t))
        .child(v_flex().flex_1().min_w(0)
          .child(x.text !== undefined ? div().font_family(mono()).text_size(12).child(lit(t, x.text, x.hits)) : div().text_size(12.5).text_color(x.status ? tone(x.status, t) : t.foreground).child(lit(t, base(x.path), x.hits)))
          .child(div().truncate().text_size(10.5).text_color(t.dim).child(x.text !== undefined ? `${x.path}:${x.line}` : near(folder(x.path)) || "./")))
        .when(Boolean(x.status), (e) => e.child(div().flex_none().text_size(10.5).font_medium().text_color(tone(x.status, t)).child(letter(x.status))));
    };
    return v_flex().id("quick-open").size_full().p(6).track_focus(this.handle).text_color(t.foreground).text_size(13).on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().h(36).flex_none().px(10).gap(9).items_center().text_size(14)
        .child(svg(ICON("search")).size(14).flex_none().text_color(t.dim))
        .child(h_flex().flex_1().min_w(0).items_center().when(Boolean(this.query), (e) => e.child(div().truncate().child(this.query))).child(div().w(1).h(16).flex_none().bg(t.accent))
          .when(!this.query, (e) => e.child(div().pl(2).truncate().text_color(t.dim).child("Open a file, or /text to search inside files")))))
      .child(div().h(1).flex_none().mx(4).mb(4).bg(t.border))
      .child(div().flex_1().min_h(0).child(list.length ? this.rows.draw(list, this.total, row) : div().px(10).py(8).text_size(12).text_color(t.dim).child(!this.at.cwd ? "No folder here" : this.error ?? (this.searching ? "Searching…" : this.query ? (this.query[0] === "/" && this.query.length < 4 ? "Type three letters or more" : "Nothing matches") : "Nothing changed yet. Type to search every file."))));
  }
}
