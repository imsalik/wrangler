// A tab's Files and Changes pane: draws the one `review.views` names and hands it commands and the keyboard.
import { checking, focused, nextCommand, panes, run, setShared, spaces, window } from "herdr";
import { Changes } from "./changes.js";
import { Files } from "./files.js";
import { enter } from "./open.js";
import { paneOf, store, viewOf } from "./repo.js";

export class Pane {
  constructor(cx) {
    this.parts = { files: new Files(cx, this), changes: new Changes(cx, this) };
    if (checking()) return;
    cx.timer.every(100, (cx) => this.settle(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const name = await nextCommand();
        try { if (name === "focus") { this.known = true; this.want(); } else this.part.command(name, cx); } catch (e) { console.log(`review.${name}`, String(e), e.stack); }
        cx.notify();
      }
    });
  }

  get pane() { return this.tab ? paneOf(this.tab) : null; }
  get part() { return this.parts[viewOf(this.tab)]; }
  get zoomed() { return Boolean(this.pane?.zoomed); }

  /** Whether a view is on screen. Copies in other tabs ask too, many times a second: the cheap test comes first. */
  shows(part) {
    const { tab } = this;
    return Boolean(tab) && focused()?.tab === tab && this.part === part && window()?.visible !== false && !panes().some((p) => p.tab === tab && p.zoomed && p.mod !== "review");
  }
  zoom() { const { pane } = this; if (pane) run("pane.zoom", { pane: pane.pane }); }
  close() { const { pane } = this; if (pane) run("pane.close", { pane: pane.pane }); }
  /** Remembers the width the divider was dragged to: a change with the window, the panes and the view as they were. The
   *  view is a border narrower than its pane. */
  measure() {
    const { width } = this.part, now = performance.now(), around = `${globalThis.__sheetWidth}|${this.zoomed}|${viewOf(this.tab)}|${panes().filter((p) => p.tab === this.tab).map((p) => p.pane)}`;
    if (around !== this.around) { this.around = around; this.still = now + 1000; } else if (width !== this.width && now > this.still && !this.zoomed) setShared("review.width", Math.round(width) + 2);
    this.width = width;
  }

  want() { this.until = null; this.wants = true; }
  /** Puts the keyboard in the view when its pane becomes the focused one or a popup over it closes: Herdr doesn't always. */
  settle(cx) {
    if (!this.tab || focused()?.tab !== this.tab) { this.mine = this.known = this.clicked = false; return; }
    const mine = focused()?.pane === this.pane?.pane && Boolean(this.pane), view = this.part;
    const popup = Boolean(globalThis.__prefix?.open || store.picker);
    if (mine && (!this.mine || view !== this.shown || (this.popup && !popup))) this.want();
    if (mine && !popup && view.keyboard()) this.held = [view, view.holder()];
    // A click brings the keyboard without Herdr noting whose it is, and it returns it after a popup only to a pane
    // that pane.go went into: step out and in.
    if (!mine) this.known = this.clicked = false;
    else if (!this.known && this.clicked && !popup && !this.zoomed && !view.press && !view.inside && view.keyboard()) { this.known = true; const { pane } = this.pane; cx.spawn(async (cx) => { await enter(pane, cx); this.want(); }); }
    else this.clicked = true;
    this.mine = mine; this.shown = view; this.popup = popup;
    if (!mine) view.inside = false;
    if (this.shows(view)) this.measure();
    if (!mine || !this.wants || popup || !this.shows(view)) return;
    this.until ??= performance.now() + 400;
    if (performance.now() > this.until) this.wants = false; else if (!view.keyboard()) view.focus(this.held?.[0] === view ? this.held[1] : null);
  }

  /** Only the shown tab's copy is drawn, so that tab is this one's. Its props can't name it: Herdr keeps a
   *  separate localStorage for each set of props, and drafts belong to every pane. */
  render(cx) { this.tab = spaces().find((s) => s.active)?.tabs.find((t) => t.active)?.id; return this.part.render(cx); }
}
