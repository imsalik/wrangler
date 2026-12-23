// The always shown empty block: runs `review.*` commands while the panel is closed, and what the panel does as a pane.
import { checking, closeOverlay, focused, layout, nextCommand, openOverlay, run, settings, window } from "herdr";
import { find, holds, location, openFile, showPanel, spot, store, visible, zoom, zoomed } from "./repo.js";

export class Host {
  constructor(cx) {
    if (checking()) return;
    if (zoomed()) zoom(false);
    cx.timer.every(200, () => this.watch());
    cx.spawn(async (cx) => { for (;;) { const name = await nextCommand(); try { this.command(name, cx); } catch (e) { console.log(`review.${name}`, String(e)); } } });
  }

  command(name, cx) {
    const [what, ...rest] = name.split(":"), arg = rest.join(":");
    if (what === "files" || what === "changes") { if (visible(what)) this.hide(); else showPanel(what); }
    else if (what === "panel") { const last = find(layout(), "panel-body")?.active ?? "files"; if (visible(last)) this.hide(); else showPanel(last); }
    else if (what === "show") showPanel(arg);
    else if (what === "zoom") { if (holds()) zoom(); else run("pane.zoom"); }
    else if (what === "close") { if (holds()) this.hide(); else run("pane.close"); }
    else if (what === "left") { if (holds()) cx.spawn((cx) => this.leave(cx)); else run("pane.go", { direction: "left" }); }
    else if (what === "prefix") cx.spawn((cx) => this.prefix(arg, cx));
    else if (what === "pick") {
      if (store.picker) { closeOverlay(store.picker); if (!arg) return; }
      openOverlay({ mod: "review", kind: "dialog", width: 640, height: 460, props: { view: "pick", at: location(), query: arg, held: holds() } });
    } else if (what === "open") { const { path, line, on } = JSON.parse(arg); openFile(path, { line, on }); }
  }

  /** Beside the open panel a tab's only pane shows its focus line too, to tell which of the two has the keyboard. */
  render(cx) {
    const wants = () => { const root = layout(), pane = find(root, "main")?.content?.pane, on = Boolean(!find(root, "panel")?.hidden && !find(root, "main")?.hidden); return pane && pane.focus_lone !== on ? { root, pane, on } : null; };
    if (!checking() && wants()) cx.spawn(() => {
      const it = wants();
      if (!it) return;
      it.pane.focus_lone = it.on;
      // layout.set forgets a theme picked in Settings unless the layout names it.
      if (settings().theme) it.root.theme = settings().theme;
      run("layout.set", { layout: it.root });
    });
    return null;
  }

  hide() { run("layout.hide", { id: "panel" }); zoom(false); const pane = focused()?.pane; if (pane) run("pane.focus", { pane }); }

  /** A pane key pressed after the prefix while the panel had the keyboard, or none: the popup was dismissed. */
  async prefix(action, cx) {
    const [name, direction] = action.split(":");
    if (name === "pane.close") return this.hide();
    if (name === "pane.split") { zoom(false); run(name, { direction }); return; }
    if (name === "pane.zoom") zoom();
    // Herdr gives the keyboard to the pane as the popup closes.
    await cx.sleep(100);
    if (name === "pane.go" && direction === "left") await this.leave(cx); else run("review.focus");
  }

  /** To the pane beside the panel. Herdr starts from the panel only when its own pane.go went in, so go in that way first. */
  async leave(cx) {
    if (zoomed()) { zoom(false); await cx.sleep(50); }
    for (let i = 0, at; i < 9 && at !== spot(); i++) { at = spot(); run("pane.go", { direction: "right" }); await cx.sleep(30); }
    run("pane.go", { direction: "left" });
  }

  /** The panes come back when the panel closes, another pane is chosen, or the keyboard goes to the one hidden behind it. */
  watch() {
    const full = store.full;
    if (!full) return;
    if (find(layout(), "panel")?.hidden || spot() !== full.spot) return zoom(false);
    full.lost = window()?.active === false || globalThis.__prefix?.open || store.picker || holds() ? 0 : full.lost + 1;
    if (full.lost > 3) zoom(false);
  }
}
