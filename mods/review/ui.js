// Drawing pieces of the review views.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, Scrollbar } from "gpui-base";
import { layoutOptions, settings, theme } from "herdr";
import { pin, store, zoom, zoomed } from "./repo.js";

export const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
export const OWN = (name) => `mods/review/${name}.svg`;
export const base = (path) => path.slice(path.lastIndexOf("/") + 1);
export const folder = (path) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
export const mono = () => settings().font_family ?? settings().font ?? "JetBrains Mono";
export const ago = (s) => {
  const d = Date.now() / 1000 - s;
  return d < 60 ? "now" : d < 3600 ? `${Math.round(d / 60)}m` : d < 86400 ? `${Math.round(d / 3600)}h` : d < 86400 * 60 ? `${Math.round(d / 86400)}d` : d < 86400 * 700 ? `${Math.round(d / 86400 / 30)}mo` : `${Math.round(d / 86400 / 365)}y`;
};

/** Code colors by token kind. */
export const ink = (t) => ({ keyword: t.ansi5, constant: t.ansi6, string: t.ansi2, number: t.ansi1, comment: t.dim, function: t.ansi4, type: t.ansi3, key: t.ansi4 });
/** The same, as the editor's syntax colors. */
export const syntax = (t) => ({ keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, boolean: t.ansi6, operator: t.muted, punctuation: t.muted, heading: t.ansi5, strong: t.foreground, code: t.ansi2, quote: t.dim, list: t.ansi5, link: t.ansi4 });

const LETTER = { "?": "U", U: "!", T: "M" };
export const letter = (s) => LETTER[s] ?? s;
export const tone = (s, t) => (s === "A" || s === "?" || s === "C" ? t.ansi2 : s === "D" ? t.ansi1 : s === "U" ? t.ansi1 : s === "R" ? t.ansi4 : t.ansi3);
export const STATUS = { A: "Added", "?": "Untracked", M: "Modified", T: "Type changed", D: "Deleted", R: "Renamed", C: "Copied", U: "Conflict" };

const EXT = { js: "ansi3", mjs: "ansi3", cjs: "ansi3", jsx: "ansi6", ts: "ansi4", tsx: "ansi6", py: "ansi4", pyi: "ansi4", sql: "ansi5", yaml: "ansi1", yml: "ansi1", json: "ansi3", toml: "ansi1", md: "ansi6", mdx: "ansi6", sh: "ansi2", bash: "ansi2", zsh: "ansi2", pl: "ansi2", rs: "ansi1", go: "ansi6", css: "ansi4", html: "ansi1", svg: "ansi5", png: "ansi5", jpg: "ansi5", jpeg: "ansi5", gif: "ansi5", webp: "ansi5", tf: "ansi5" };
const PICTURE = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;
/** A file's icon, colored by its kind. */
export function fileIcon(path, t, size = 14) {
  const ext = base(path).split(".").pop().toLowerCase();
  const name = PICTURE.test(path) ? "image" : /^(md|mdx|markdown|txt|rst)$/.test(ext) ? "text" : EXT[ext] ? "code" : "file";
  return svg(OWN(name)).size(size).flex_none().text_color(t[EXT[ext]] ?? t.muted);
}

/** A 24px icon button. */
export const tool = (t, id, icon, label, on, click, size = 14) => div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
  .when(on, (e) => e.bg(t.selected)).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
  .tooltip(label).accessibility_label(label).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((e, cx) => { cx.stop_propagation(); click(e, cx); }).child(svg(icon).size(size));

/** One line of colored tokens. */
export const painted = (toks, colors, h, hot = null) => h_flex().h(h).items_center().overflow_hidden().children(toks.map((k) => div().flex_none().whitespace_nowrap().when(Boolean(k.kind), (e) => e.text_color(colors[k.kind])).when(Boolean(k.hot), (e) => e.h(18).flex().items_center().rounded(3).bg(hot)).child(k.text)));

/** Joined choices: [[id, label], ...], or [id, icon, tooltip]. */
export const segments = (t, id, list, now, pick) => h_flex().flex_none().p(2).gap(2).rounded(7).bg(t.raised).children(list.map(([key, label, tip]) =>
  div().id(`${id}-${key}`).px(8).h(20).flex().items_center().rounded(5).text_size(12).cursor_pointer().when(now === key, (e) => e.bg(t.background).text_color(t.foreground).font_medium())
    .when(now !== key, (e) => e.text_color(t.muted).hover((s) => s.text_color(t.foreground))).on_click((_e, cx) => pick(key, cx)).when(Boolean(tip), (e) => e.px(6).tooltip(tip).accessibility_label(tip)).child(tip ? svg(label).size(13) : label)));

export const counts = (t, add, del, size = 11) => h_flex().flex_none().gap(5).text_size(size).font_family(mono())
  .when(add > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${add}`))).when(del > 0, (e) => e.child(div().text_color(t.ansi1).child(`−${del}`)));

/** Text with the letters at `hits` in the accent color. */
export const lit = (t, text, hits) => {
  if (!hits?.length) return div().truncate().child(text);
  const on = new Set(hits), parts = [];
  for (let i = 0; i < text.length; i++) { const hot = on.has(i), last = parts.at(-1); if (last && last.hot === hot) last.text += text[i]; else parts.push({ hot, text: text[i] }); }
  return h_flex().min_w(0).overflow_hidden().children(parts.map((p) => div().flex_none().whitespace_nowrap().when(p.hot, (e) => e.text_color(t.accent).font_semibold()).child(p.text)));
};
/** Where a query's letters fall in a text, the last run that fits best; null when they don't. */
export function hitsIn(text, query) {
  const low = text.toLowerCase(), out = [];
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const at = low.lastIndexOf(word);
    if (at >= 0) { for (let i = 0; i < word.length; i++) out.push(at + i); continue; }
    let j = low.length - 1;
    const got = [];
    for (let i = word.length - 1; i >= 0; i--, j--) { while (j >= 0 && low[j] !== word[i]) j--; if (j < 0) return null; got.push(j); }
    out.push(...got);
  }
  return out;
}

/** A plain scroll area that builds only the rows near the screen, so rows keep their own clicks and hovers.
 *  Rows are { y, h } plus whatever draw(row, i) needs. */
export class Rows {
  constructor(id) { this.id = id; this.scroll = ScrollHandle.new(); this.from = 0; this.view = 800; this.across = 400; this.aim = null; this.total = 0; }
  get offset() { return this.scroll.offset().y; }
  /** Where the view is, or is about to be. */
  get now() { return this.aim && Math.abs(this.offset - this.aim.y) >= 2 ? this.aim.y : this.offset; }
  /** The index of the row at y. */
  at(rows, y) {
    let a = 0, b = rows.length - 1;
    while (a < b) { const m = (a + b + 1) >> 1; if (rows[m].y <= y) a = m; else b = m - 1; }
    return a;
  }
  /** Scrolls [y, y + h) to the top, the middle, or only as far as needed; x too in content wider than the view. */
  to(y, h, where = "near", x = null) {
    // An aim not reached yet is where the view is about to be.
    const v = this.view, waiting = this.aim && Math.abs(this.offset - this.aim.y) >= 2, now = waiting ? this.aim.y : this.offset, max = Math.max(0, this.total - v);
    let top = where === "top" ? y : where === "center" ? y - (v - h) / 2 : y < now + 8 ? y - 24 : y + h > now + v - 8 ? y + h - v + 24 : now;
    top = Math.max(0, Math.min(max, top));
    const w = this.across, was = this.scroll.offset().x, left = x === null || x < w - 24 ? 0 : x < was + 60 ? x - 80 : x > was + w - 24 ? x - w + 80 : was;
    if (Math.abs(top - now) < 1 && !waiting && (x === null || Math.abs(left - was) < 1)) return;
    // The handle only reveals a child: an invisible one as large as the view, where the view should be.
    this.aim = { y: top, h: v, x: left, w: x === null ? 1 : w }; this.from = top;
    this.scroll.scroll_to_item(0);
  }
  /** Whether the person scrolled far enough from the rows built last. */
  moved() { return Math.abs(this.offset - this.from) > 240; }
  draw(rows, total, draw, { width = null, wheel, over = [] } = {}) {
    this.total = total;
    if (!this.aim || Math.abs(this.offset - this.aim.y) < 2) this.from = this.offset;
    const lo = this.from - 700, hi = this.from + this.view + 700, built = [];
    if (rows.length) for (let i = this.at(rows, Math.max(0, lo)); i < rows.length && rows[i].y < hi; i++) built.push(draw(rows[i], i).absolute().top(rows[i].y).left(0).right(0).h(rows[i].h));
    return this.area(div().relative().h(total).when(width === null, (e) => e.w_full()).when(width !== null, (e) => e.min_w_full().w(width)).children(built).children(over), width, wheel);
  }
  /** Scrolls content of any height. */
  free(content) { this.from = this.offset; this.total = Math.max(this.total, this.scroll.content_size().height); return this.area(content); }
  area(inner, width = null, wheel = null) {
    const area = div().id(this.id).size_full().track_scroll(this.scroll);
    return div().relative().size_full().min_h(0)
      .on_size_change((size, cx) => { const v = size.height / settings().zoom, w = size.width / settings().zoom; if (Math.abs(v - this.view) > 1 || Math.abs(w - this.across) > 1) { this.view = v; this.across = w; cx.notify(); } })
      .child((width === null ? area.overflow_y_scroll() : area.overflow_scroll())
        .on_scroll_wheel((_e, cx) => { this.aim = null; if (this.moved() || wheel?.()) cx.notify(); })
        .child(div().absolute().left(this.aim?.x ?? 0).w(this.aim?.w ?? 1).top(this.aim?.y ?? 0).h(this.aim?.h ?? 1))
        .child(inner))
      .child(Scrollbar.vertical(this.id).absolute().inset_0());
  }
}

/** A right-hand column whose left edge drags its width. */
export function side(t, view, id, content) {
  return div().w(view.sideW).flex_none().h_full().relative().border_l(1).border_color(t.border)
    .child(content)
    .child(div().id(id).absolute().top(0).bottom(0).left(-3).w(6).cursor_col_resize().hover((s) => s.bg(t.accent + "60")).when(Boolean(view.drag), (e) => e.bg(t.accent + "60"))
      .on_mouse_down("left", (e, cx) => { view.drag = { x: e.position.x, w: view.sideW }; cx.stop_propagation(); cx.notify(); }));
}
/** On the view's root: follows its side column's drag, and keeps the keyboard in the view when it is clicked. Rendered
 *  Markdown takes the focus itself and needs it to copy, so text selected there counts as the view's (`inside`). */
export const dragging = (el, view, done) => el
  .on_mouse_down("left", (e) => { view.press = e.position; })
  .on_mouse_down_out(() => { view.inside = false; view.out = true; })
  .on_window_mouse_move((e, cx) => {
    if (!view.drag) return;
    if (e.pressed_button !== "left") { view.drag = null; done(); cx.notify(); return; }
    view.sideW = Math.round(Math.min(Math.max(180, view.width - 240), 560, Math.max(160, view.drag.w - (e.position.x - view.drag.x) / settings().zoom))); cx.notify();
  })
  .on_window_mouse_up("left", (e, cx) => {
    const { press, out } = view; view.press = view.out = null;
    if (view.drag) { view.drag = null; done(); cx.notify(); return; }
    if (out || view.keyboard()) return;
    if (press && Math.abs(e.position.x - press.x) + Math.abs(e.position.y - press.y) < 4) view.focus(); else if (press || store.full) view.inside = true;
  });

export const stretchButton = (t, id) => tool(t, id, OWN(zoomed() ? "shrink" : "expand"), zoomed() ? "Back beside the panes (f)" : "Full screen (f)", false, () => zoom());

/** Says the view shows another worktree than the pane's folder; a click goes back. */
export const elsewhere = (t, at, text) => h_flex().id("elsewhere").flex_initial().min_w(0).max_w(260).h(20).px(6).gap(5).items_center().rounded(5).cursor_pointer().bg(t.ansi6 + "22").text_size(11).text_color(t.ansi6).hover((s) => s.bg(t.ansi6 + "3a"))
  .tooltip(`Showing ${at.cwd}\nBack to ${at.home} (Esc)`).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { pin(at, null); cx.notify(); })
  .child(div().min_w(0).truncate().child(text)).child(svg(ICON("x")).size(10).flex_none());

/** The panes' frame on a view: `accent` while it has the keyboard beside them, else their line when they are cards. */
export const outline = (t, view) => {
  const lit = view.lit && !zoomed(), cards = (layoutOptions().pane_gaps ?? "off") !== "off";
  return div().absolute().inset_0().when(lit || cards, (e) => e.rounded(11).border_1().border_color(lit ? t.accent : t.border));
};

export const empty = (t, icon, title, note) => v_flex().size_full().items_center().justify_center().gap(8).p(24)
  .child(svg(icon).size(26).text_color(t.dim)).child(div().text_size(13).text_color(t.muted).child(title))
  .when(Boolean(note), (e) => e.child(div().max_w(320).text_center().text_size(12).text_color(t.dim).child(note)));

export { theme };

/** The view's keys over it: [[group, [[keys, what], ...]], ...]. */
export function helpSheet(t, groups, wide, close) {
  const cap = (k) => div().flex_none().px(5).h(18).flex().items_center().rounded(4).bg(t.raised).text_size(11).font_family(mono()).child(k);
  return div().absolute().inset_0().p(16).flex().items_center().justify_center().bg("#00000059").on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); close(cx); })
    .child(div().id("help-sheet").max_w(wide ? 640 : 340).w_full().max_h_full().overflow_y_scroll().p(16).rounded(12).border_1().border_color(t.border).bg(t.popover).shadow_lg()
      .child(h_flex().flex_wrap().items_start().gap(20).children(groups.map(([name, rows]) => v_flex().w(wide ? 290 : 300).gap(5)
        .child(div().text_size(11).text_color(t.accent).font_medium().child(name))
        .children(rows.map(([keys, what]) => h_flex().gap(8).items_center().text_size(12).child(h_flex().w(118).flex_none().gap(4).children(keys.split(" ").map(cap))).child(div().flex_1().min_w(0).text_color(t.muted).child(what))))))));
}
