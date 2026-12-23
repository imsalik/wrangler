// Opens a tab's review pane at its right edge, as tall as the tab. Herdr only splits one pane, so where the edge is a
// stack of terminals, all but the first step out of the tab (they keep running) and return to their places beside it.
import { exec, focused, panes, run, shared, spaces } from "herdr";
import { lastPane, paneOf } from "./repo.js";

const local = (id) => id.slice(id.indexOf("/") + 1);
const leaves = (n) => (n.children ? n.children.flatMap(leaves) : [n]);
const request = '{"jsonrpc":"2.0","id":1,"method":"doc.get","params":{"name":"herdr-app"}}';

/** The tab's splits as Herdr keeps them, each leaf with its pane as `pane`. */
async function tree(tab) {
  const on = spaces().find((s) => s.tabs.some((t) => t.id === tab))?.machine ?? null;
  const r = await exec("sh", ["-c", `printf '%s\\n' '${request}' | hc connect`], { on, timeout: 5000 });
  const root = JSON.parse(r.stdout).result.value.spaces.flatMap((s) => s.tabs).find((t) => t.id === local(tab))?.root;
  const flat = (n) => (n.children?.length === 1 ? flat({ ...n.children[0], size: n.size ?? n.children[0].size }) : n.children ? { ...n, children: n.children.map(flat) } : { ...n, pane: panes().find((p) => local(p.pane) === n.id) });
  return root && flat(root);
}

export async function openPane(tab, cx) {
  // Quick at first: a size set before the next frame spares the terminals beside it a second resize.
  const until = async (fn, tries = 260) => { for (let i = 0; i < tries; i++) { const v = fn(); if (v) return v; await cx.sleep(i < 60 ? 0 : 10); } return null; };
  const at = (terminal) => panes().find((p) => p.tab === tab && p.terminal === terminal)?.pane;
  const own = panes().filter((p) => p.tab === tab), from = lastPane(tab)?.pane ?? own[0]?.pane;
  const root = own.length > 1 ? await tree(tab).catch(() => null) : null;
  let edge = root && (root.type === "row" ? root.children[root.children.length - 1] : root);
  if (edge && !leaves(edge).every((n) => n.pane?.terminal || leaves(edge).length === 1)) edge = null;
  const [first, ...rest] = edge ? leaves(edge) : [];

  for (const n of rest) run("terminal.park", { terminal: n.pane.terminal });
  if (rest.length) await until(() => rest.every((n) => !at(n.pane.terminal)));
  run("pane.split", { direction: "right", pane: first?.pane?.pane ?? from, mod: "review", props: { view: "pane" } });
  const mine = await until(() => paneOf(tab)?.pane);
  if (!mine) return;
  // Herdr wants one in the row that fills the rest.
  for (const id of root ? (root.type === "row" ? root.children.filter((n) => n.size?.px).map((n) => n.id) : []) : [local(from)]) run("layout.resize", { id, weight: 1 });
  const across = globalThis.__sheetWidth;
  run("layout.resize", { id: local(mine), px: Math.round(Math.min(shared("review.width") ?? 620, across ? across * 0.65 : Infinity)) });

  if (rest.length) {
    const rebuild = async (node, pane) => {
      if (!node.children) return;
      const heads = [pane];
      for (const kid of node.children.slice(1)) {
        const { terminal, name } = leaves(kid)[0].pane;
        run("pane.focus", { pane: heads[heads.length - 1] });
        run("terminal.keep", { terminal, place: node.type === "row" ? "right" : "down" });
        const back = await until(() => at(terminal));
        if (!back) throw new Error(`${terminal} did not come back`);
        if (name) run("pane.rename", { pane: back, name });
        heads.push(back);
      }
      for (let i = 0; i < heads.length; i++) await rebuild(node.children[i], heads[i]);
    };
    try { await rebuild(edge, first.pane.pane); } finally { for (const n of rest) if (!at(n.pane.terminal)) run("terminal.keep", { terminal: n.pane.terminal }); }
  }
  if (root) {
    const weigh = (was, now) => {
      if (!was?.children || now?.children?.length !== was.children.length) return;
      was.children.forEach((n, i) => { run("layout.resize", { id: now.children[i].id, weight: n.size?.weight ?? 1 }); weigh(n, now.children[i]); });
    };
    const now = await tree(tab), beside = now.children.filter((n) => n.id !== local(mine));
    weigh(root.type === "row" ? root : { children: [{ ...root, size: { weight: 1 } }] }, { children: beside });
  }
  if (focused()?.tab === tab) await enter(mine, cx);
}

/** After a review pane closed: one that traded places with it was left its fixed width, and fills the rest again. */
export async function unfix(tab, cx) {
  await cx.sleep(600);
  const root = paneOf(tab) ? null : await tree(tab).catch(() => null);
  for (const n of !root ? [] : root.children ?? [root]) if (n.size?.px) run("layout.resize", { id: n.id, weight: 1 });
}

/** Focuses the pane, stepping out of it and back in: Herdr returns the keyboard after a popup only to a mod that pane.go
 *  went into. The pane can be anywhere in its tab, so each side is tried until one has a neighbor. */
export async function enter(mine, cx) {
  const there = () => focused()?.pane === mine;
  if (!there()) { run("pane.focus", { pane: mine }); await cx.sleep(20); }
  for (const [out, back] of [["left", "right"], ["right", "left"], ["up", "down"], ["down", "up"]]) {
    run("pane.go", { direction: out }); await cx.sleep(20);
    if (there()) continue;
    run("pane.go", { direction: back }); await cx.sleep(20);
    if (!there()) run("pane.focus", { pane: mine });
    return;
  }
}
