// The space switcher (projects.goto): open spaces, searched by name only, as a tree. A repo's row is its main
// checkout's space (only a heading when that isn't open or doesn't match), its linked worktrees' spaces nest
// under it; spaces outside git are rows of their own. Opens on the previous space (host's smru), so open + Enter
// flips between two.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, panes, run, spaces } from "herdr";
import { ICON, allProjects, checkoutOf, expand, closeSelf, follow, hints, place, reveal, smru, spaceHue, tilde, windowed } from "./ui.js";

const ROW = 28, MAX = 16;
const base = (p) => (p ?? "").replace(/\/+$/, "").split("/").pop();

/** Where f matches name: { rank, at: matched indices }, null when it doesn't. Prefix, word start, substring, subsequence. */
function match(name, f) {
  if (!f) return { rank: 0, at: [] };
  const n = name.toLowerCase(), span = (i) => Array.from({ length: f.length }, (_, k) => i + k);
  if (n.startsWith(f)) return { rank: 0, at: span(0) };
  const w = n.search(new RegExp(`[^a-z0-9]${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  if (w >= 0) return { rank: 1, at: span(w + 1) };
  const i = n.indexOf(f);
  if (i >= 0) return { rank: 2, at: span(i) };
  const at = [];
  for (let k = 0, j = 0; k < n.length && j < f.length; k++) if (n[k] === f[j]) { at.push(k); j++; }
  return at.length === f.length ? { rank: 3, at } : null;
}

function glyph(t, st) {
  const box = h_flex().w(14).flex_none().items_center().justify_center();
  if (st === "working") return box.child(svg(ICON("spinner")).size(11).text_color(t.working).spin(900));
  if (st === "blocked") return box.child(div().size(13).rounded(4).bg(t.blocked + "26").text_size(10).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!"));
  if (st === "done") return box.child(svg(ICON("circle-check")).size(11).text_color(t.done));
  if (st === "idle") return box.child(div().size(6).rounded(3).border(1.5).border_color(t.idle));
  return box;
}

/** A letter avatar: filled for a saved project, hollow otherwise. */
const avatar = (t, color, name, saved) => h_flex().size(16).flex_none().rounded(4).items_center().justify_center().text_size(9.5).font_bold()
  .when(saved, (el) => el.bg(color ?? t.dim).text_color("#ffffff"))
  .when(!saved, (el) => el.border(1).border_color(t.dim).text_color(t.dim))
  .child([...name][0]?.toUpperCase() ?? "?");

/** Whether a saved project owns this folder: a repo's main checkout (git), else a project folder holding it. */
function saved(on, co, cwd) {
  const inside = (root) => cwd === root || !!cwd?.startsWith(`${root}/`);
  return allProjects().some((x) => (x.machine ?? null) === (on ?? null) && (co ? expand(x.folder) === co.main : inside(expand(x.folder))));
}

const chip = (t, text) => div().flex_none().px(5).h(15).flex().items_center().rounded(4).bg(t.raised).text_size(10).text_color(t.dim).child(text);

/** name with the matched characters in the accent color. */
function lit(t, name, at, color) {
  if (!at.length) return div().min_w(0).truncate().text_color(color).child(name);
  const on = new Set(at), parts = [];
  let run = "", hot = false;
  const flush = () => { if (run) parts.push(div().flex_none().when(hot, (el) => el.text_color(t.accent).font_bold()).child(run)); run = ""; };
  [...name].forEach((c, i) => { if (on.has(i) !== hot) { flush(); hot = on.has(i); } run += c; });
  flush();
  return h_flex().min_w(0).overflow_hidden().text_color(color).children(parts);
}

export const views = {
  goto: {
    close: closeSelf,
    grabs: true,

    start() {
      this.filter = "";
      this.list = { off: 0 };
      this.here = focused()?.space ?? null;
      this.sel = this.rows().find((r) => r.s && r.s.id !== this.here)?.key ?? null;
      follow(this);
    },

    /** Every space: { s, m (match, null when filtered out), cwd, co, branch, seen (order) }. */
    spaces() {
      const ps = panes(), order = smru(), f = this.filter.trim().toLowerCase();
      return spaces().map((s) => {
        const i = order.indexOf(s.id), cwd = place(s, ps), co = checkoutOf(cwd, s.machine) ?? null;
        return { s, m: match(s.name, f), cwd, co, branch: co?.branch ?? s.branch, seen: s.id === this.here ? 1e9 : i < 0 ? 1e6 + s.index : i };
      });
    },

    /** Rows: { key, s?, depth, label, color, path, branch, m }. A row without s is a heading. */
    rows() {
      const groups = new Map();
      for (const r of this.spaces()) {
        const g = r.co ? `${r.s.machine ?? ""}|${r.co.main}` : `s:${r.s.id}`;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(r);
      }
      const score = (r) => (r.m ? r.m.rank * 1e10 + r.seen : Infinity);
      const out = [];
      const list = [...groups.values()].map((rs) => ({ rs, best: Math.min(...rs.map(score)) })).filter((g) => g.best < Infinity);
      for (const { rs } of list.sort((a, b) => a.best - b.best)) {
        const co = rs[0].co, main = rs.find((r) => !r.co?.linked), top = main?.m ? main : null;
        const color = (main && spaceHue(main.s.id)) || spaceHue(rs[0].s.id) || null, own = saved(rs[0].s.machine, co, rs[0].cwd);
        if (top) out.push({ ...top, key: top.s.id, depth: 0, label: top.s.name, color, own, path: tilde(co ? co.main : top.cwd) });
        else out.push({ key: `h:${rs[0].s.id}`, depth: 0, label: co ? base(co.main) : rs[0].s.name, color, own, path: co ? tilde(co.main) : "", machine: rs[0].s.machine, m: { at: [] } });
        for (const r of rs.filter((r) => r !== main && r.m).sort((a, b) => score(a) - score(b)))
          out.push({ ...r, key: r.s.id, depth: 1, label: r.s.name, tint: color ?? null });
      }
      return out;
    },

    go(r) {
      if (!r?.s) return;
      this.close();
      run("space.select", { id: r.s.id });
    },

    setFilter(f) {
      this.filter = f;
      this.sel = null;
      this.list.off = 0;
    },

    row(t, r, on) {
      const el = h_flex().id(`gt-${r.key}`).h(ROW).px(8).gap(8).items_center().rounded(6).text_size(13)
        .when(!!r.s, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.go(r)))
        .when(on, (el) => el.bg(t.selected));
      if (r.depth) el.child(div().relative().w(16).h_full().flex_none()
        .child(div().absolute().left(7).top(0).w(7).h(ROW / 2).border_l(1).border_b(1).rounded_bl(4).border_color((r.tint ?? t.accent) + "66")));
      else el.child(avatar(t, r.color, r.label, r.own));
      el.child(div().flex_shrink(0).max_w(240).child(lit(t, r.label, r.m.at, !r.s ? t.dim : r.depth ? t.muted : t.foreground)))
        .when(!!r.s?.machine || !!r.machine, (el) => el.child(chip(t, r.s?.machine ?? r.machine)))
        .when(r.s?.id === this.here, (el) => el.child(chip(t, "here")))
        .when(!r.depth && !!r.path, (el) => el.child(div().flex_shrink(1).min_w(0).truncate().text_size(11.5).text_color(t.dim).child(r.path)))
        .child(div().flex_1().min_w(8));
      if (!r.s) return el;
      return el
        .when(!!r.branch, (el) => el.child(h_flex().flex_shrink(1).max_w(240).min_w(0).gap(5).items_center().text_size(11.5).text_color(t.dim)
          .child(svg(ICON("branch")).size(11).flex_none().when(!!r.depth, (el) => el.text_color(r.tint ?? t.accent)))
          .child(div().min_w(0).truncate().child(r.branch))))
        .child(glyph(t, r.s.status));
    },

    draw(t) {
      const rows = this.rows(), n = rows.length, pick = rows.filter((r) => r.s).length;
      let at = rows.findIndex((r) => r.key === this.sel);
      if (at < 0) { at = rows.findIndex((r) => r.s); this.sel = rows[at]?.key ?? null; this.list.off = 0; }
      if (!this.shown) { this.shown = true; reveal(this.list, at, MAX); }
      const sel = rows[at];
      const move = (d) => {
        if (!pick) return;
        do at = (at + d + n) % n; while (!rows[at].s);
        this.sel = rows[at].key;
        reveal(this.list, at === rows.findIndex((r) => r.s) ? 0 : at, MAX);
      };
      return v_flex().id("goto").track_focus(this.handle).key_context("WranglerDialog").size_full().bg(t.popover).text_size(13)
        .on_action("wrangler::Next", (_e, cx) => { move(1); cx.notify(); })
        .on_action("wrangler::Prev", (_e, cx) => { move(-1); cx.notify(); })
        .on_action("wrangler::Back", (_e, cx) => { if (this.filter) { this.setFilter(""); cx.notify(); } else this.close(); })
        .on_key_down((e, cx) => {
          const m = e.modifiers ?? {}, k = e.key;
          if (k === "enter") return this.go(sel);
          else if (k === "down" || (m.control && (k === "j" || k === "n"))) move(1);
          else if (k === "up" || (m.control && (k === "k" || k === "p"))) move(-1);
          else if (m.control && k === "u") this.setFilter("");
          else if (k === "backspace" || (m.control && k === "w")) this.setFilter(m.control || m.alt ? this.filter.replace(/\S*\s*$/, "") : this.filter.slice(0, -1));
          else if (e.key_char && !m.control && !m.alt && !m.platform) this.setFilter(this.filter + e.key_char);
          else return;
          cx.stop_propagation();
          cx.notify();
        })
        .child(h_flex().h(42).flex_none().px(14).gap(10).items_center().border_b(1).border_color(t.border)
          .child(svg(ICON("search")).size(14).flex_none().text_color(t.dim))
          .child(h_flex().flex_1().min_w(0).items_center().text_size(13.5)
            .when(!!this.filter, (el) => el.child(div().truncate().text_color(t.foreground).child(this.filter)))
            .child(div().w(1).h(16).flex_none().bg(t.accent))
            .when(!this.filter, (el) => el.child(div().pl(2).truncate().text_color(t.dim).child("Go to a space…")))))
        .child(v_flex().flex_1().min_h(0).p(6)
          .when(!!n, (el) => el.child(windowed(t, "gt-list", this.list, n, MAX, ROW, (i) => this.row(t, rows[i], i === at))))
          .when(!n, (el) => el.child(div().px(10).py(8).text_color(t.dim).child(this.filter ? "No space matches." : "No spaces."))))
        .child(h_flex().flex_none().px(14).py(8).gap(10).items_center().border_t(1).border_color(t.border)
          .child(hints(t, [["↵", "go"], ["↑↓", "move"], ["esc", "close"]]))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`${pick} space${pick === 1 ? "" : "s"}`)));
    },
  },
};
