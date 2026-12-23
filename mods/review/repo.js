// What the review views share: where the person is, git reads (git.pl, one process each) and their results.
// Everything read stays in globalThis.__wranglerReview, so switching spaces, scopes or views draws at once from
// the last read and refreshes behind it.
import { agents, appHome, exec, focused, hc, layout, panes, readTextFile, run, spaces, watchFolder, window } from "herdr";
import { dirtyRows, parse } from "./diff.js";

export const store = globalThis.__wranglerReview ??= { states: new Map(), tops: new Map(), branches: new Map(), comments: new Map(), script: null, open: null, picks: 0 };
// A reload strands the reads under way.
for (const s of store.states.values()) s.loading = s.freshening = 0;

export const stored = (name, fallback) => { try { return JSON.parse(localStorage.getItem(name) ?? "null") ?? fallback; } catch { return fallback; } };
export const keep = (name, value) => { try { localStorage.setItem(name, JSON.stringify(value)); } catch {} };

/** The folder and machine of the pane the person works in. With the keyboard elsewhere (this panel, a mod's pane) it
 *  is the tab's last focused terminal, and only then its space's folder: that one can be another checkout. A worktree
 *  picked for that pane (`pin`) takes the folder's place, which is then `home`. */
export function location() {
  const space = spaces().find((s) => s.active), f = focused(), all = panes(), last = (store.last ??= new Map());
  const here = all.find((p) => p.pane === f?.pane && p.cwd);
  if (here) last.set(here.tab, here.pane);
  const tab = all.filter((p) => p.tab === f?.tab && p.cwd), pane = here ?? tab.find((p) => p.pane === last.get(f?.tab)) ?? tab.find((p) => p.focused) ?? tab[0];
  const block = f?.pane === null && f.terminal && f.cwd ? f : null;
  const on = block?.terminal.includes("/") ? block.terminal.split("/")[0] : block ? null : space?.machine ?? null;
  const cwd = block?.cwd ?? pane?.cwd ?? f?.cwd ?? space?.folder ?? null, key = pane?.pane ?? space?.id, pinned = store.pins?.get(key);
  return pinned?.from === cwd ? { cwd: pinned.to, on, key, home: cwd } : { cwd, on, key, home: null };
}
/** Shows a worktree for the pane in place of its own folder, until it changes folder; or its own again (null). */
export function pin(at, to) {
  const from = at.home ?? at.cwd, own = store.tops.get(`${at.on ?? ""}|${from}`) ?? from;
  if (to && to !== own) (store.pins ??= new Map()).set(at.key, { from, to }); else store.pins?.delete(at.key);
}

export const find = (node, id) => node?.id === id ? node : (node?.children ?? []).reduce((hit, child) => hit ?? find(child, id), null);

/** Which mod has the keyboard, noted by its views while they do. The prefix popup reads it as it opens and hands that
 *  mod its pane keys (`<mod>.prefix:<action>`): by then the popup has the keyboard and Herdr only knows the pane. */
const board = (globalThis.__keyboard ??= { mod: null, at: 0 });
export const hold = () => { board.mod = "review"; board.at = performance.now(); };
export const holds = () => board.mod === "review" && performance.now() - board.at < 400;

/** Whether the panel has the whole sheet: the panes beside it are hidden. */
export const zoomed = () => Boolean(find(layout(), "main")?.hidden);
export const spot = () => { const f = focused(); return `${f?.space}|${f?.tab}|${f?.pane}`; };
export function zoom(on = !zoomed()) {
  const panel = find(layout(), "panel");
  if (!panel || on === zoomed()) return;
  if (on) {
    if (panel.size?.px) keep("panelWidth", panel.size.px);
    store.full = { spot: spot(), lost: 0 }; store.focus = { view: find(panel, "panel-body")?.active };
    run("layout.resize", { id: "panel", weight: 1 }); run("layout.hide", { id: "main" });
  } else {
    store.full = null;
    run("layout.show", { id: "main" }); run("layout.resize", { id: "panel", px: stored("panelWidth", 620) });
  }
}

/** Whether a node of the layout is on screen: nothing above it hidden or behind another child of a stack. */
export function visible(id) {
  if (window()?.visible === false) return false;
  const walk = (node) => {
    if (node?.id === id) return [node];
    for (const child of node?.children ?? []) { const path = walk(child); if (path) return [node, ...path]; }
    return null;
  };
  const path = walk(layout());
  return Boolean(path) && path.every((node, i) => !node.hidden && (node.type !== "stack" || node.active === path[i + 1]?.id));
}

/** Runs git.pl in a folder: its sections as { name: [fields, ...] }, plus `raw`. */
export async function read({ cwd, on }, command, ...args) {
  const path = `${appHome()}/mods/review/git.pl`;
  if (on) store.script ??= await readTextFile(path);
  const r = await exec("perl", on ? ["-e", store.script, "--", command, ...args] : [path, command, ...args], { cwd, on, timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `git.pl ${command} failed`);
  const out = { raw: r.stdout };
  for (const part of r.stdout.split("\x1e").slice(1)) {
    const cut = part.indexOf("\n");
    (out[part.slice(0, cut)] ??= []).push(part.slice(cut + 1).split("\0"));
  }
  return out;
}

export const hash = (text) => { let h = 5381; for (let i = 0; i < text.length; i += text.length > 20000 ? 7 : 1) h = (h * 33 ^ text.charCodeAt(i)) >>> 0; return `${text.length.toString(36)}.${h.toString(36)}`; };

/** A changed file: status, counts, and its patch parsed when first drawn. */
export class File {
  constructor([status, path, old, add, del, flag, body], dirty) {
    Object.assign(this, { status, path, old, add: +add, del: +del, flag, body, dirty, gaps: new Map(), lines: null });
  }
  same(o) { return o && this.status === o.status && this.old === o.old && this.add === o.add && this.del === o.del && this.flag === o.flag && this.dirty === o.dirty && this.body === o.body; }
  get hunks() {
    if (!this.parsed) { this.parsed = parse(this.body); if (this.dirty) dirtyRows(this.parsed, this.dirty); }
    return this.parsed;
  }
  /** Changes when the patch does: what a "viewed" mark is tied to. */
  get mark() { return (this.marked ??= hash(`${this.status}${this.add},${this.del}${this.body}`)); }
}

/** The state of a folder's changes in a scope ({ kind: "work" | "branch" | "commit", base?, sha?, ws? }): the last read's, or an empty one. */
export function stateOf(at, spec) {
  const top = store.tops.get(`${at.on ?? ""}|${at.cwd}`) ?? at.cwd;
  const key = JSON.stringify([at.on ?? "", top, spec.kind, spec.kind === "branch" ? spec.base ?? "" : spec.sha ?? "", Boolean(spec.ws)]);
  let s = store.states.get(key);
  if (!s) {
    s = { key, at, spec, files: [], tracked: [], fresh: [], loaded: 0, took: 0, freshAt: 0, freshTook: 0, ver: 0 };
    store.states.set(key, s);
    if (store.states.size > 40) store.states.delete(store.states.keys().next().value);
  }
  return s;
}

const reuse = (list, old) => { const by = new Map(old.map((f) => [f.path, f])); return list.map((f) => { const was = by.get(f.path); return f.same(was) ? was : f; }); };

/** Reads the changes (tracked files first, untracked ones when `fresh`); calls `drawn` after each part that changed something. */
export async function load(at, spec, { fresh = true, drawn }) {
  let s = stateOf(at, spec);
  const alone = async (field, fn) => {
    if (s[field] && Date.now() - s[field] < 60000) return;
    s[field] = Date.now();
    try { await fn(); } catch (e) { s.error = String(e?.message ?? e); s.ver++; } finally { s[field] = 0; drawn(); }
  };
  const merge = () => { s.files = [...s.tracked, ...s.fresh].sort((a, b) => order(a.path, b.path)); s.ver++; };
  const tracked = () => alone("loading", async () => {
    const from = Date.now(), r = await read(at, "changes", spec.kind, spec.kind === "branch" ? spec.base ?? "" : spec.sha ?? "", spec.ws ? "1" : "");
    s.took = Date.now() - from; s.loaded = Date.now();
    if (r.raw === s.raw) return;
    if (r.repo) {
      const [top, dir, common, branch, detached] = r.repo[0], id = `${at.on ?? ""}|${at.cwd}`;
      if (store.tops.get(id) !== top) { store.tops.set(id, top); const to = stateOf(at, spec); if (to !== s) { to.took = s.took; to.loaded = s.loaded; to.loading = 0; s.loading = 0; s = to; } }
      Object.assign(s, { top, dir, common, branch, detached });
    }
    s.raw = r.raw;
    [s.base, s.defaultBase] = r.base?.[0] ?? [null, s.defaultBase];
    s.commits = (r.commits?.[0]?.[0] ?? "").split("\n").filter(Boolean).map((l) => { const [sha, when, who, ...what] = l.split("\t"); return { sha, at: +when, who, title: what.join("\t") }; });
    s.commit = r.commit?.[0] ?? null;
    [s.since, s.to] = r.since?.[0] ?? [null, null];
    s.error = r.error?.[0]?.[1] ?? null; s.norepo = r.error?.[0]?.[0] === "norepo";
    const dirty = new Map((r.dirty ?? []).map(([path, hunks]) => [path, hunks]));
    s.tracked = reuse((r.file ?? []).map((f) => new File(f, dirty.get(f[1]) ?? "")), s.tracked);
    if (s.norepo) s.fresh = [];
    merge();
  });
  const untracked = () => alone("freshening", async () => {
    const from = Date.now(), r = await read(at, "fresh");
    s.freshTook = Date.now() - from; s.freshAt = Date.now();
    if (r.raw === s.freshRaw) return;
    s.freshRaw = r.raw; s.freshCount = +(r.count?.[0]?.[0] ?? 0);
    const all = spec.kind === "branch" ? "0,1000000,0" : "";
    s.fresh = reuse((r.file ?? []).map((f) => new File(f, all)), s.fresh);
    merge();
  });
  await tracked();
  if (fresh && spec.kind !== "commit" && !s.norepo) await untracked();
}

/** Folders first at each level, then by name. */
export function order(a, b) {
  const x = a.split("/"), y = b.split("/");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const dx = i < x.length - 1, dy = i < y.length - 1;
    return dx === dy ? (x[i].toLowerCase() < y[i].toLowerCase() ? -1 : 1) : dx ? -1 : 1;
  }
  return x.length - y.length;
}

/** The whole patch of a file that was too large for the list. */
export async function loadPatch(s, file) {
  const r = await read({ cwd: s.top, on: s.at.on }, "patch", s.since, s.to ?? "", s.spec.ws ? "1" : "", file.path, file.old);
  const [f] = r.file ?? [];
  if (!f) return false;
  file.body = f[6]; file.parsed = null; file.flag = f[6] ? "" : f[5]; file.full = true;
  return true;
}

/** A file's text on the new side, for the unchanged lines between hunks. */
export async function newSide(s, file) {
  const on = s.at.on;
  if (!s.to) return readTextFile(`${s.top}/${file.path}`, { on });
  const r = await exec("git", ["show", `${s.to}:${file.path}`], { cwd: s.top, on });
  return r.code === 0 ? r.stdout : null;
}

/** A file's text at a revision, or null when it isn't there. */
export async function textAt(top, on, rev, path) {
  const r = await exec("git", ["--no-optional-locks", "show", `${rev}:${path}`], { cwd: top, on }).catch(() => null);
  return r?.code === 0 ? r.stdout : null;
}

const NOISE = /\/(node_modules|\.venv|venv|__pycache__|\.mypy_cache|\.ruff_cache|\.pytest_cache|target|dist|build|\.next|\.turbo)\//;
/** Whether a watch batch can change what is shown: files outside usual build folders, or .git's HEAD and branches. */
export const matters = (paths, root) => paths.some((p) => {
  if (p === root) return true;
  const git = p.indexOf("/.git/");
  if (git >= 0) return !p.endsWith(".lock") && /^\/\.git\/(HEAD|MERGE_HEAD|packed-refs|refs\/heads\/.*|worktrees\/[^/]+\/(HEAD|logs\/HEAD))$/.test(p.slice(git));
  return !NOISE.test(p) && !p.endsWith("/.git");
});

/** Follows one folder at a time: calls changed(paths) for batches that matter. */
export class Watch {
  constructor(changed) { this.changed = changed; }
  set(root, cx) {
    if (this.root === root) return;
    this.root = root; this.pending?.cancel(); this.pending = null;
    if (!root) return;
    cx.spawn(async (cx) => {
      try {
        while (this.root === root) {
          this.pending = watchFolder(root);
          const paths = await this.pending;
          if (this.root === root && paths.length && matters(paths, root)) this.changed(paths, cx);
        }
      } catch { if (this.root === root) this.root = null; }
    });
  }
}

/** The branches of a repo from the cache, and a refresh when older than a few seconds. */
export async function loadBranches(at, drawn) {
  const id = `${at.on ?? ""}|${at.cwd}`, had = store.branches.get(id);
  if (had && Date.now() - had.at < 5000) return;
  const r = await read(at, "branches");
  if (r.raw === had?.raw) { had.at = Date.now(); return; }
  const lines = (name) => (r[name]?.[0]?.[0] ?? "").split("\n").filter(Boolean).map((l) => l.split("\t"));
  const local = lines("local").map(([when, name, upstream, worktree]) => ({ name, at: +when, upstream, worktree, key: name.toLowerCase() }));
  const names = new Set(local.map((b) => b.name));
  const remote = lines("remote").map(([when, name]) => { const short = name.slice(name.indexOf("/") + 1); return { name, short, at: +when, remote: true, twin: names.has(short), key: name.toLowerCase() }; });
  const [top, , , current] = r.repo[0];
  store.branches.set(id, { at: Date.now(), raw: r.raw, top, current, default: r.default?.[0]?.[0] || null, local, remote, remotes: [...new Set(remote.map((b) => b.name.slice(0, b.name.indexOf("/") + 1)))] });
  drawn();
}
export const branchesOf = (at) => store.branches.get(`${at.on ?? ""}|${at.cwd}`) ?? null;

/** The agent comments go to: the focused pane's, else the tab's, else the space's. */
export function target() {
  const f = focused();
  if (!f) return null;
  const all = agents();
  return all.find((a) => a.pane === f.pane || a.address === f.terminal || a.address === f.agent) ?? all.find((a) => a.tab === f.tab) ?? all.find((a) => a.space === f.space) ?? null;
}

export const commentsOf = (top) => { let list = store.comments.get(top); if (!list) store.comments.set(top, (list = [])); return list; };

/** Sends a repo's comments to an agent as places and words; it reads the code itself. */
export async function sendComments(top, about) {
  const list = commentsOf(top), agent = target();
  if (!list.length || !agent) return null;
  const inside = location().home ? ` Paths are in the worktree ${top}.` : "";
  const lines = list.map((c) => {
    const text = c.text.replace(/\n/g, "\n  ");
    return !c.path ? `- ${text}` : c.removed ? `- ${c.path}, removed lines ${c.lines} (${c.side ?? "HEAD"} side): ${text}` : `- ${c.path}:${c.lines}: ${text}`;
  });
  const r = await hc(["send", agent.address, [`Review comments on ${about}. Line numbers are the current files'.${inside}`, ...lines].join("\n"), "--json"]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
  store.comments.set(top, []);
  run("agent.focus", { terminal: agent.address });
  return `Sent ${lines.length === 1 ? "1 comment" : `${lines.length} comments`} to ${agent.title || agent.program.name}`;
}

/** Opens a file in the Files view ({ path: absolute, line? }) and shows the panel on it. */
export function openFile(path, { line = null, on = null, diff = false } = {}) {
  store.open = { path, line, on, diff, id: ++store.picks };
  showPanel("files");
}
/** Shows a changed file in the Changes view. */
export function openChange(path) { store.change = { path, id: ++store.picks }; showPanel("changes"); }
export function showPanel(child) {
  store.focus = { view: child };
  run("layout.select", { stack: "panel-body", child });
  run("layout.show", { id: "panel" });
}
/** Gives a view the keyboard showPanel asked for, and again if a closing popup hands it to the pane right after. */
function settle(name, view) {
  const want = store.focus;
  if (want?.view !== name || globalThis.__prefix?.open || store.picker || !visible(name)) return;
  want.until ??= performance.now() + 350;
  if (performance.now() > want.until) store.focus = null; else if (!view.keyboard()) view.focus();
}
/** Follows the keyboard in and out of a view, often: Herdr has no event for it. `lit` is what its outline shows. */
export function beat(name, view, cx) {
  const popup = globalThis.__prefix?.open;
  settle(name, view);
  if (popup) view.inside = false;
  const on = view.keyboard();
  if (on) hold();
  if (!popup && on !== view.lit) { view.lit = on; cx.notify(); }
}

const CACHE = "mods/review/.cache";
/** Pictures by path, as files the app can draw; undefined while one is being copied in, null when it can't be. */
export function pictures(paths, cx) {
  const all = (store.pictures ??= new Map()), now = Date.now(), want = paths.filter((p) => !(now - all.get(p)?.at < 3000));
  if (want.length) {
    for (const p of want) all.set(p, { name: all.get(p)?.name, at: now });
    cx.spawn(async (cx) => {
      const r = await read({ cwd: appHome() }, "picture", `${appHome()}/${CACHE}`, ...want).catch(() => null);
      let fresh = false;
      want.forEach((p, i) => { const name = r?.names[0][i] || null; if (all.get(p).name !== name) { all.set(p, { name, at: Date.now() }); fresh = true; } });
      if (fresh) cx.notify();
    });
  }
  return paths.map((p) => { const name = all.get(p)?.name; return name === undefined ? undefined : name && `${CACHE}/${name}`; });
}
