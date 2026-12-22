// The always shown empty block: runs `review.*` commands while the panel is closed.
import { closeOverlay, focused, nextCommand, openOverlay, run } from "herdr";
import { location, openFile, showPanel, store, visible } from "./repo.js";

export class Host {
  constructor(cx) { cx.spawn(async () => { for (;;) { const name = await nextCommand(); try { this.command(name); } catch (e) { console.log(`review.${name}`, String(e)); } } }); }

  command(name) {
    const [what, ...rest] = name.split(":"), arg = rest.join(":");
    if (what === "files" || what === "changes") {
      if (visible(what)) { run("layout.hide", { id: "panel" }); const pane = focused()?.pane; if (pane) run("pane.focus", { pane }); }
      else showPanel(what);
    } else if (what === "pick") {
      if (store.picker) { closeOverlay(store.picker); if (!arg) return; }
      openOverlay({ mod: "review", kind: "dialog", width: 640, height: 460, props: { view: "pick", at: location(), query: arg } });
    } else if (what === "open") { const { path, line, on } = JSON.parse(arg); openFile(path, { line, on }); }
  }
}
