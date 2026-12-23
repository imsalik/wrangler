// review: Files and Changes in one pane per tab ("pane"), quick open ("pick"), and "host", an empty block that is
// always shown so `review.*` commands work with no pane open. props.view picks one.
import { View, div } from "gpui-kit";
import { props } from "herdr";
import { Host } from "./host.js";
import { Pane } from "./pane.js";
import { Pick } from "./pick.js";

const VIEWS = { pane: Pane, host: Host, pick: Pick };

export default class Review extends View {
  init(_props, cx) { const Part = VIEWS[props()?.view]; if (Part) this.part = new Part(cx); }
  close() { this.part?.gone?.(); }
  // Herdr refuses state changes while drawing, and spawn runs up to its first await: what a draw starts waits for its end.
  render(cx) { return this.part?.render?.({ spawn: (fn) => cx.spawn(async (cx) => { await cx.sleep(0); return fn(cx); }), notify() {} }) ?? div(); }
}
