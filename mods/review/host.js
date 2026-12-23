// The always shown empty block: runs the `review.*` commands that open, switch and close a tab's pane.
import { checking, closeOverlay, focused, nextCommand, openOverlay, panes, run } from "herdr";
import { enter, openPane, unfix } from "./open.js";
import { location, openFile, paneOf, setView, store, stored, viewOf } from "./repo.js";

export class Host {
  constructor(cx) {
    if (checking()) return;
    cx.timer.every(500, (cx) => this.tidy(cx));
    cx.spawn(async (cx) => { for (;;) { const name = await nextCommand(); try { this.command(name, cx); } catch (e) { console.log(`review.${name}`, String(e), e.stack); } } });
  }

  command(name, cx) {
    const [what, ...rest] = name.split(":"), arg = rest.join(":");
    if (what === "files" || what === "changes") this.toggle(what, cx);
    else if (what === "panel") this.toggle(paneOf() ? viewOf(focused()?.tab) : stored("last", "files"), cx);
    else if (what === "show") this.show(arg, cx);
    else if (what === "pick") {
      if (store.picker) { closeOverlay(store.picker); if (!arg) return; }
      openOverlay({ mod: "review", kind: "dialog", width: 640, height: 460, props: { view: "pick", at: location(), query: arg } });
    } else if (what === "open") { const { path, line } = JSON.parse(arg); openFile(path, { line }); }
  }

  /** Closes a tab left with nothing but its review pane, as Herdr closes one whose last terminal ends. */
  tidy(cx) {
    const all = panes(), open = all.filter((p) => p.mod === "review").map((p) => p.tab), alone = all.filter((p) => p.mod === "review" && !all.some((q) => q.tab === p.tab && q.pane !== p.pane)).map((p) => p.tab);
    for (const tab of alone) if (this.alone?.includes(tab)) run("tab.close", { id: tab, confirmed: true });
    this.alone = alone;
    for (const tab of this.had ?? []) if (!open.includes(tab) && all.some((p) => p.tab === tab)) cx.spawn((cx) => unfix(tab, cx));
    this.had = open;
  }

  /** Behind a zoomed pane it isn't showing. */
  toggle(view, cx) {
    const tab = focused()?.tab, pane = paneOf(tab);
    if (pane && viewOf(tab) === view && !this.covering(tab)) run("pane.close", { pane: pane.pane }); else this.show(view, cx);
  }
  covering(tab) { return panes().find((p) => p.tab === tab && p.zoomed && p.mod !== "review"); }

  show(view, cx) {
    const tab = focused()?.tab, over = this.covering(tab);
    if (!tab) return;
    setView(tab, view);
    if (over) run("pane.zoom", { pane: over.pane });
    const pane = paneOf(tab);
    if (pane) return void (focused().pane === pane.pane || cx.spawn((cx) => enter(pane.pane, cx)));
    if (this.opening) return;
    this.opening = true;
    cx.spawn(async (cx) => { try { await openPane(tab, cx); } catch (e) { console.log("review: opening the pane", String(e), e.stack); } finally { this.opening = false; } });
  }
}
