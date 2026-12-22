// Patches as rows, and line diffs of a buffer against its base. No drawing and no Herdr calls in here.
import { language, lex, mark } from "./highlight.js";

/** Pads each tab to the next 4-column stop: text elements draw a tab as nothing. */
export function untab(text) {
  if (!text.includes("\t")) return text;
  const parts = text.split("\t");
  let out = "";
  for (let i = 0; i < parts.length - 1; i++) { out += parts[i]; out += " ".repeat(4 - out.length % 4); }
  return out + parts.at(-1);
}

/** A patch's hunks: [{ old, next, oldN, nextN, context, rows: [{ kind: "+" | "-" | " ", old?, next?, text }] }]. */
export function parse(body) {
  const hunks = [];
  let hunk = null, old = 0, next = 0;
  for (const line of body.split("\n")) {
    if (line[0] === "@") {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(line);
      if (!m) continue;
      old = +m[1]; next = +m[3];
      hunk = { old, next, oldN: +(m[2] ?? 1), nextN: +(m[4] ?? 1), context: m[5], rows: [] };
      // An empty side counts from the line before it.
      if (!hunk.oldN) old = ++hunk.old;
      if (!hunk.nextN) next = ++hunk.next;
      hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    const kind = line[0], text = untab(line.slice(1));
    if (kind === "-") hunk.rows.push({ kind, old: old++, text });
    else if (kind === "+") hunk.rows.push({ kind, next: next++, text });
    else if (kind === " ") hunk.rows.push({ kind, old: old++, next: next++, text });
  }
  for (const h of hunks) pair(h.rows);
  return hunks;
}

/** Marks the changed words of removed and added lines that stand for each other. */
function pair(rows) {
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind !== "-") { i++; continue; }
    let j = i; while (rows[j]?.kind === "-") j++;
    let k = j; while (rows[k]?.kind === "+") k++;
    const dels = j - i, adds = k - j;
    if (dels && adds && dels <= 60 && adds <= 60) for (let n = 0; n < Math.min(dels, adds); n++) rows[i + n].mate = rows[j + n], rows[j + n].mate = rows[i + n];
    i = Math.max(k, i + 1);
  }
}

const WORDS = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g;

/** The changed [start, end) ranges of two versions of a line, or null when little of it stayed the same. */
export function wordDiff(a, b) {
  if (a === b) return null;
  const x = a.match(WORDS) ?? [], y = b.match(WORDS) ?? [];
  let s = 0; while (s < x.length && s < y.length && x[s] === y[s]) s++;
  let e = 0; while (e < x.length - s && e < y.length - s && x[x.length - 1 - e] === y[y.length - 1 - e]) e++;
  const p = x.slice(s, x.length - e), q = y.slice(s, y.length - e), keepX = new Set(), keepY = new Set();
  if (p.length && q.length && p.length * q.length <= 6000) {
    const w = q.length + 1, t = new Uint16Array((p.length + 1) * w);
    for (let i = p.length - 1; i >= 0; i--) for (let j = q.length - 1; j >= 0; j--) t[i * w + j] = p[i] === q[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    for (let i = 0, j = 0; i < p.length && j < q.length;) {
      if (p[i] === q[j]) { keepX.add(i++); keepY.add(j++); } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++; else j++;
    }
  }
  const size = (list) => list.reduce((n, word) => n + (word.trim() ? word.length : 0), 0);
  const same = size(x) - size(p) + size(p.filter((_, i) => keepX.has(i)));
  if (same < 0.35 * Math.max(size(x), size(y)) && same < 0.8 * Math.min(size(x), size(y))) return null;
  const ranges = (all, mid, keep) => {
    const out = [];
    let at = all.slice(0, s).join("").length;
    mid.forEach((word, i) => {
      const end = at + word.length, last = out.at(-1);
      if (!keep.has(i)) { if (last && last[1] === at) last[1] = end; else out.push([at, end]); }
      // A space or a lone character kept between two changes reads as part of them.
      else if (last && last[1] === at && word.length === 1 && i + 1 < mid.length && !keep.has(i + 1)) last[1] = end;
      at = end;
    });
    return out;
  };
  // Realigned spaces only count when nothing else changed.
  const both = [[a, ranges(x, p, keepX)], [b, ranges(y, q, keepY)]], words = both.map(([text, list]) => list.filter(([from, to]) => text.slice(from, to).trim()));
  return words.some((list) => list.length) ? words : both.map(([, list]) => list);
}

/** A row's tokens, lexed with its hunk's block state and its changed words marked; cached on the row. */
export function tokensOf(row, rows, path) {
  if (row.toks) return row.toks;
  const lang = language(path);
  if (!rows.lexed) {
    rows.lexed = true;
    let old = null, next = null;
    for (const r of rows) {
      if (r.kind !== "+") { r.state = old; old = quick(r.text, lang, old); }
      if (r.kind !== "-") { r.state = next; next = quick(r.text, lang, next); }
    }
  }
  let ranges = null;
  if (row.mate && row.words === undefined) {
    const [del, add] = row.kind === "-" ? [row, row.mate] : [row.mate, row], d = wordDiff(del.text, add.text);
    del.words = d?.[0] ?? null; add.words = d?.[1] ?? null;
  }
  ranges = row.words;
  return (row.toks = mark(lex(row.text, lang, row.state).toks, ranges));
}
/** The state after a line, lexing it only when it can change. */
const quick = (text, lang, state) => (state ? text.includes(state) : text.includes("/*") || text.includes('"""') || text.includes("'''")) ? lex(text, lang, state).state : state;

/** Whether a hunk row is uncommitted, from the working tree's own hunks ("start,added,removed" on the new side). */
export function dirtyRows(hunks, spec) {
  const own = spec.split(" ").filter(Boolean).map((h) => h.split(",").map(Number));
  const added = (n) => own.some(([start, add]) => n >= start && n < start + add), removed = (n) => own.some(([start, add, del]) => del && n === (add ? start : start + 1));
  for (const h of hunks) {
    let next = h.next;
    for (const r of h.rows) {
      if (r.kind === "-") r.dirty = removed(next);
      else { if (r.kind === "+") r.dirty = added(r.next); next = r.next + 1; }
    }
  }
}

/** Rows side by side: [{ left, right }], removed and added runs next to each other. */
export function split(rows) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind === " ") { out.push({ left: rows[i], right: rows[i] }); i++; continue; }
    let j = i; while (rows[j]?.kind === "-") j++;
    let k = j; while (rows[k]?.kind === "+") k++;
    for (let n = 0; n < Math.max(j - i, k - j); n++) out.push({ left: i + n < j ? rows[i + n] : null, right: j + n < k ? rows[j + n] : null });
    i = k;
  }
  return out;
}

const MAX_EDITS = 1500;

/** The changed blocks between two texts' lines: [{ a, aN, b, bN }], 0-based starts and counts (Myers, common ends trimmed). */
export function lineDiff(a, b) {
  let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length; while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const n = ea - s, m = eb - s;
  if (!n && !m) return [];
  if (!n || !m) return [{ a: s, aN: n, b: s, bN: m }];
  const max = Math.min(n + m, MAX_EDITS), off = max + 1, v = new Int32Array(2 * max + 3), trace = [];
  let found = -1;
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1, y = x - k;
      while (x < n && y < m && a[s + x] === b[s + y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = d; break outer; }
    }
  }
  if (found < 0) return [{ a: s, aN: n, b: s, bN: m }];
  const blocks = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const w = trace[d], at = (k) => w[k + d + 1], k = x - y;
    const pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1, px = at(pk), py = px - pk;
    const sx = pk === k + 1 ? px : px + 1, sy = sx - k; // where the edit ends and the common run starts
    const last = blocks.at(-1);
    const ax = s + px, by = s + py, aN = sx - px, bN = sy - py;
    if (last && last.a === ax + aN && last.b === by + bN) { last.a = ax; last.b = by; last.aN += aN; last.bN += bN; }
    else blocks.push({ a: ax, aN, b: by, bN });
    x = px; y = py;
  }
  return blocks.reverse();
}
