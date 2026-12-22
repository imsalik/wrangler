// Writing a comment for the agent, and the pending ones.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { commentsOf, sendComments, target } from "./repo.js";
import { ICON, OWN, base, plural } from "./ui.js";

export class Composer {
  /** closed(cx): the keyboard goes back to the view. */
  constructor(closed) {
    this.closed = closed; this.on = null; this.typing = false; this.tray = false; this.row = null;
    this.input = TextareaState.new({ placeholder: "Tell the agent what to change here", rows: 3 });
    this.input.on("submit", (_e, cx) => this.add(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
  }
  /** at: { top, path?, lines?, removed?, side?, key? }; editing: a pending comment to change. */
  open(at, cx, editing = null) { this.on = { ...at, editing }; this.input.set_value(editing?.text ?? ""); this.input.focus(); cx.notify(); }
  close(cx) { this.on = null; this.typing = false; this.input.set_value(""); this.closed(cx); cx.notify(); }
  add(cx) {
    const text = this.input.value().trim();
    if (!this.on || !text) return;
    const { top, editing, ...at } = this.on, list = commentsOf(top);
    if (editing) editing.text = text; else list.push({ ...at, text });
    this.note = null; this.close(cx);
  }
  drop(top, comment, cx) { const list = commentsOf(top), i = list.indexOf(comment); if (i >= 0) list.splice(i, 1); if (!list.length) this.tray = false; if (this.on?.editing === comment) this.close(cx); cx.notify(); }
  /** Opens the pending comments for the keyboard. */
  list(top, cx) { const n = commentsOf(top).length; if (!n) this.note = { text: "No comments yet: c on a line writes one" }; else if (this.tray && this.row !== null) { this.tray = false; this.row = null; } else { this.tray = true; this.row = 0; } cx.notify(); }
  /** Keys while writing or in the list; true when taken. */
  key(e, cx) {
    if (!this.typing && this.tray && this.row !== null) {
      const list = commentsOf(this.top), k = e.keystroke, go = (by) => { this.row = Math.max(0, Math.min(list.length - 1, this.row + by)); };
      if (k === "j" || k === "down") go(1); else if (k === "k" || k === "up") go(-1);
      else if (k === "enter" && list[this.row]) this.show(list[this.row], cx);
      else if ((k === "x" || k === "backspace") && list[this.row]) { this.drop(this.top, list[this.row], cx); go(0); }
      else if (k === "escape" || k === "shift-c") { this.tray = false; this.row = null; } else return false;
      return true;
    }
    if (!this.typing) return false;
    if (e.keystroke === "escape") this.close(cx); else if (e.keystroke === "cmd-enter" || e.keystroke === "ctrl-enter") this.add(cx); else return false;
    return true;
  }
  send(top, about, cx) {
    if (this.sending || !commentsOf(top).length || !target()) return;
    this.sending = true; this.note = null; cx.notify();
    cx.spawn(async (cx) => {
      try { this.note = { text: await sendComments(top, about) }; this.tray = false; } catch (e) { this.note = { text: `Not sent: ${e?.message ?? e}`, bad: true }; }
      this.sending = false; cx.notify();
    });
  }

  draw(t) {
    const at = this.on, title = at.path ? `${base(at.path)}:${at.lines}${at.removed ? " (removed)" : ""}` : "General comment";
    const button = (id, label, main, click) => div().id(id).px(10).h(24).flex().items_center().rounded(6).cursor_pointer().when(main, (e) => e.bg(t.solid).text_color(t.solid_foreground)).when(!main, (e) => e.text_color(t.muted).hover((s) => s.bg(t.hover))).on_click((_e, cx) => { cx.stop_propagation(); click(cx); }).child(label);
    return v_flex().id("composer").w_full().h(124).p(8).gap(6).rounded(8).bg(t.popover).border_1().border_color(t.accent).font_family(this.font).text_size(12).text_color(t.foreground)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().id("composer-box").flex_1().min_h(0).overflow_hidden().cursor_text().child(Textarea.new(this.input).size_full().text_size(12.5).text_color(t.foreground)))
      .child(h_flex().gap(6).items_center().child(svg(OWN("comment")).size(12).flex_none().text_color(t.accent)).child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(title))
        .child(button("composer-cancel", "Cancel", false, (cx) => this.close(cx))).child(button("composer-add", at.editing ? "Save  ⌘↵" : "Add  ⌘↵", true, (cx) => this.add(cx))));
  }

  /** The bar under a view while comments wait, with their list when open. show(comment, cx) goes to one. */
  bar(t, top, about, show) {
    this.top = top; this.show = show;
    const list = commentsOf(top), agent = target(), can = list.length > 0 && Boolean(agent) && !this.sending;
    if (!list.length && !this.note) return null;
    return v_flex().flex_none().border_t(1).border_color(t.border)
      .when(this.tray && list.length > 0, (e) => e.child(v_flex().id("tray").max_h(200).overflow_y_scroll().p(6).children(list.map((c, i) =>
        h_flex().id(`pending-${i}`).h(28).flex_none().gap(8).px(8).items_center().rounded(6).cursor_pointer().when(this.row === i, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => show(c, cx))
          .child(div().flex_none().max_w(200).truncate().text_size(11).text_color(t.accent).child(c.path ? `${base(c.path)}:${c.lines}` : "General"))
          .child(div().flex_1().min_w(0).truncate().text_size(12).child(c.text.replace(/\n/g, " ")))
          .child(div().id(`pending-x-${i}`).p(3).rounded(4).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Remove").on_click((_e, cx) => { cx.stop_propagation(); this.drop(top, c, cx); }).child(svg(ICON("x")).size(11)))))))
      .child(h_flex().h(40).px(8).gap(8).items_center()
        .when(list.length > 0, (e) => e.child(div().id("tray-toggle").flex_none().px(8).h(26).flex().items_center().gap(6).rounded(6).bg(t.accent + "26").text_color(t.accent).text_size(12).cursor_pointer().hover((s) => s.bg(t.accent + "40")).tooltip("Pending comments (⇧C)").on_click((_e, cx) => { this.tray = !this.tray; this.row = null; cx.notify(); })
          .child(plural(list.length, "comment")).child(svg(ICON(this.tray ? "chevron-down" : "chevron-right")).size(11))))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(this.note?.bad ? t.ansi1 : t.dim).child(this.note?.text ?? ""))
        .when(!list.length, (e) => e.child(div().id("note-x").p(4).rounded(4).text_color(t.dim).hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.note = null; cx.notify(); }).child(svg(ICON("x")).size(11))))
        .when(list.length > 0, (e) => e.child(div().id("comments-send").flex_none().max_w(260).h(26).px(12).flex().items_center().rounded(6).bg(can ? t.solid : t.raised).text_color(can ? t.solid_foreground : t.dim).text_size(12).when(can, (e) => e.cursor_pointer())
          .tooltip(agent ? "Send to the agent (s)" : "No agent in this space").on_click((_e, cx) => this.send(top, about, cx)).child(div().truncate().child(this.sending ? "Sending…" : agent ? `Send to ${agent.title || agent.program.name}` : "No agent here")))));
  }
}
