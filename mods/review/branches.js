// The branch picker: type to search, local branches first, remote ones once you type or ask. It takes keys on its
// own handle and shows the typed text itself: an input would swallow the arrows and Esc.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, run } from "herdr";
import { branchesOf, loadBranches, read } from "./repo.js";
import { Rows, ICON, ago, base, hitsIn, lit } from "./ui.js";

const ROW = 30, HEAD = 26, MAX = 400;

export class Branches {
  /** mode "base" compares with the picked branch; "switch" checks it out. done(cx) closes. */
  constructor(cx, { done, pick }) {
    this.done = done; this.pickBase = pick;
    this.handle = cx.focus_handle(); this.rows = new Rows("branch-rows");
  }

  open(mode, at, now, cx) {
    Object.assign(this, { mode, at, now, query: "", index: null, remote: false, error: null, sure: null, busy: null });
    this.handle.focus();
    cx.spawn(async (cx) => {
      try { await loadBranches(at, () => cx.notify()); } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
    cx.notify();
  }

  /** What the list shows: [{ head } | { branch, hits }]. A remote branch with a local twin only shows when "origin/" is typed. */
  list() {
    const data = branchesOf(this.at);
    if (!data) return [];
    const memo = `${data.at}|${this.query}|${this.remote}|${this.mode}|${this.now}`;
    if (memo === this.memo) return this.items;
    const q = this.query.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean);
    const rank = (b) => { const w = words[0], k = b.key, tail = k.slice(k.lastIndexOf("/") + 1); return k === q || b.short === q ? 0 : k.startsWith(w) || tail.startsWith(w) ? 1 : 2; };
    const match = (list) => !words.length ? list : list.filter((b) => words.every((w) => b.key.includes(w))).map((b, i) => [rank(b), i, b]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
    const out = [], section = (head, list, more = 0) => { if (list.length) { out.push({ head: more ? `${head} · first ${MAX}` : head, n: list.length + more }); for (const branch of list) out.push({ branch, hits: words.length ? hitsIn(branch.name, q) : null }); } };
    const all = [...data.local, ...data.remote];
    const pinned = this.mode === "base" ? all.find((b) => b.name === data.default) : null;
    if (pinned && match([pinned]).length) section("Default", [pinned]);
    const locals = match(data.local).filter((b) => b !== pinned && !(this.mode === "base" && b.name === data.current));
    if (this.mode === "switch") locals.sort((a, b) => Number(b.name === data.current) - Number(a.name === data.current));
    section("Local", locals);
    const remotes = match(data.remote).filter((b) => b !== pinned && (!b.twin || (this.mode === "base" && data.remotes?.some((r) => q.startsWith(r)))));
    if (words.length || this.remote || !locals.length) section("Remote", remotes.slice(0, MAX), Math.max(0, remotes.length - MAX));
    else if (remotes.length) out.push({ more: remotes.length });
    let y = 0;
    for (const item of out) { item.y = y; item.h = item.branch ? ROW : HEAD; y += item.h; }
    this.total = y; this.items = out; this.memo = memo;
    if (!out[this.index]?.branch) this.index = this.first(out);
    return out;
  }
  /** The highlight starts on the branch in use, else the first one. */
  first(out) { const on = out.findIndex((x) => x.branch?.name === this.now); return on >= 0 && !this.query ? on : out.findIndex((x) => x.branch); }

  type(text, cx) { this.query = text; this.index = null; this.sure = null; this.error = null; this.rows.to(0, 1, "top"); cx.notify(); }

  key(e, cx) {
    const m = e.modifiers ?? {}, list = this.list();
    const step = (by) => { let i = this.index + by; while (list[i] && !list[i].branch) i += by; if (list[i]) { this.index = i; this.rows.to(list[i].y, ROW); this.sure = null; } cx.notify(); };
    if (e.key === "down" || (m.control && (e.key === "n" || e.key === "j"))) step(1);
    else if (e.key === "up" || (m.control && (e.key === "p" || e.key === "k"))) step(-1);
    else if (e.key === "enter" || e.key === "tab") { if (list[this.index]?.branch) this.choose(list[this.index].branch, cx); }
    else if (e.key === "escape") { if (this.query) this.type("", cx); else this.done(cx); }
    else if (e.key === "backspace") this.type(m.platform || m.alt ? "" : this.query.slice(0, -1), cx);
    else if (m.platform && e.key === "v") this.type(this.query + (cx.read_from_clipboard() ?? "").trim(), cx);
    else if (e.key_char && !m.control && !m.platform) this.type(this.query + e.key_char, cx);
    else return false;
    return true;
  }

  choose(branch, cx) {
    if (this.busy) return;
    if (this.mode === "base") { this.done(cx); return this.pickBase(branch.name === branchesOf(this.at)?.default ? null : branch.name, cx); }
    const data = branchesOf(this.at);
    if (branch.name === data.current) return this.done(cx);
    // Checked out in another worktree: go there instead, git can't check it out twice.
    if (branch.worktree) {
      const space = spaces().find((s) => s.folder === branch.worktree && (s.machine ?? null) === (this.at.on ?? null));
      if (space) run("space.select", { id: space.id }); else run("space.new", { name: base(branch.worktree), folder: branch.worktree, ...(this.at.on ? { machine: this.at.on } : {}) });
      return this.done(cx);
    }
    const busy = spaces().find((s) => s.active)?.status === "working";
    if (busy && this.sure !== branch.name) { this.sure = branch.name; return cx.notify(); }
    this.busy = branch.name; this.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await read(this.at, "switch", branch.name, branch.remote ? "1" : "");
        if (r.code?.[0]?.[0]?.trim() !== "0") throw new Error((r.out?.[0]?.[0] ?? "").trim() || "git switch failed");
        this.done(cx, true);
      } catch (e) { this.error = String(e?.message ?? e); }
      this.busy = null; cx.notify();
    });
  }

  draw(t, width) {
    const list = this.list(), data = branchesOf(this.at), h = Math.min(this.total ?? 0, 360);
    const chip = (text, color) => div().flex_none().px(5).h(16).flex().items_center().rounded(4).bg(color + "22").text_size(10.5).text_color(color).child(text);
    const row = (item, i) => {
      if (item.more) return h_flex().id("branch-more").px(10).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.remote = true; cx.notify(); })
        .child(`Show ${item.more.toLocaleString("en-US")} remote branches, or type to search them`);
      if (item.head) return h_flex().px(10).pt(4).items_center().text_size(11).text_color(t.dim).child(div().flex_1().child(item.head)).child(item.n > 5 ? item.n.toLocaleString("en-US") : "");
      const b = item.branch, on = i === this.index;
      return h_flex().id(`branch-${b.name}`).px(10).gap(8).items_center().rounded(6).cursor_pointer().text_size(12.5).when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.index = i; this.choose(b, cx); })
        .child(svg(ICON(b.remote ? "server" : "branch")).size(12).flex_none().text_color(b.name === this.now ? t.accent : t.dim))
        .child(div().flex_1().min_w(0).text_color(b.remote ? t.muted : t.foreground).child(lit(t, b.name, item.hits)))
        .when(this.busy === b.name, (e) => e.child(svg(ICON("spinner")).size(12).flex_none().text_color(t.muted).spin(900)))
        .when(b.name === data.current, (e) => e.child(chip("current", t.accent)))
        .when(Boolean(b.worktree) && b.name !== data.current, (e) => e.child(chip("worktree", t.ansi6)))
        .child(div().w(30).flex_none().text_right().text_size(11).text_color(t.dim).child(b.at ? ago(b.at) : ""));
    };
    const title = this.mode === "base" ? "Compare with" : "Switch to";
    return v_flex().id("branch-picker").track_focus(this.handle).w(Math.min(420, width - 20)).p(4).rounded(10).border_1().border_color(t.border).bg(t.popover).shadow_lg().text_color(t.foreground)
      .on_key_down((e, cx) => { if (this.key(e, cx)) cx.stop_propagation(); })
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down_out((_e, cx) => this.done(cx))
      .child(h_flex().h(32).px(10).gap(8).items_center().text_size(13)
        .child(svg(ICON("search")).size(13).flex_none().text_color(t.dim))
        .child(h_flex().flex_1().min_w(0).items_center().when(Boolean(this.query), (e) => e.child(div().truncate().child(this.query))).child(div().w(1).h(15).flex_none().bg(t.accent))
          .when(!this.query, (e) => e.child(div().pl(2).truncate().text_color(t.dim).child(`${title} a branch…`)))))
      .child(div().h(1).mx(4).mb(4).bg(t.border))
      .when(list.length > 0, (e) => e.child(div().h(h).child(this.rows.draw(list, this.total, row))))
      .when(!list.length, (e) => e.child(div().px(10).py(8).text_size(12).text_color(t.dim).child(this.error ? "" : data ? "No branch matches" : "Loading branches…")))
      .when(Boolean(this.sure), (e) => e.child(div().px(10).py(6).text_size(12).text_color(t.blocked).child(`An agent is working in this checkout. Pick ${this.sure} again to switch anyway.`)))
      .when(Boolean(this.error), (e) => e.child(div().px(10).py(6).text_size(12).text_color(t.ansi1).child(this.error)));
  }
}
