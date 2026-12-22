// Vim motions over a text: where a key moves the cursor, as UTF-16 offsets. The cursor sits on a character.
const kind = (c) => (c === undefined || /\s/.test(c) ? 0 : /[\p{L}\p{N}_\ud800-\udfff]/u.test(c) ? 1 : 2);
export const lineStart = (t, at) => (at > 0 ? t.lastIndexOf("\n", at - 1) + 1 : 0);
export const lineEnd = (t, at) => { const i = t.indexOf("\n", at); return i < 0 ? t.length : i; };
const inside = (t, at) => { const a = lineStart(t, at), b = lineEnd(t, at); return whole(t, Math.max(a, Math.min(at, b - 1))); };
const whole = (t, at) => (at > 0 && /[\udc00-\udfff]/.test(t[at] ?? "") ? at - 1 : at);
/** The end of the character at `at`. */
export const after = (t, at) => Math.min(t.length, at + (/[\ud800-\udbff]/.test(t[at] ?? "") ? 2 : 1));
const blank = (t, at) => { const a = lineStart(t, at); return a + /^[^\S\n]*/.exec(t.slice(a, lineEnd(t, a)))[0].length; };
const empty = (t, at) => t[at] === "\n" && (at === 0 || t[at - 1] === "\n");

function down(t, at, n) {
  let a = lineStart(t, at);
  for (; n > 0; n--) { const i = t.indexOf("\n", a); if (i < 0) break; a = i + 1; }
  for (; n < 0 && a > 0; n++) a = lineStart(t, a - 1);
  return a;
}
function word(t, at) {
  const k = kind(t[at]); let i = at;
  if (k) while (i < t.length && kind(t[i]) === k) i++; else i++;
  while (i < t.length && !kind(t[i]) && !empty(t, i)) i++;
  return i;
}
function back(t, at) {
  let i = at - 1;
  while (i > 0 && !kind(t[i]) && !empty(t, i)) i--;
  const k = kind(t[i]);
  if (k) while (i > 0 && kind(t[i - 1]) === k) i--;
  return Math.max(0, i);
}
function end(t, at) {
  let i = at + 1;
  while (i < t.length && !kind(t[i])) i++;
  const k = kind(t[i]);
  while (i + 1 < t.length && kind(t[i + 1]) === k) i++;
  return Math.min(i, t.length);
}
function paragraph(t, at, by) {
  const isBlank = (a) => lineEnd(t, a) === a;
  let a = lineStart(t, at);
  const next = () => { const b = down(t, a, by); if (b === a) return false; a = b; return true; };
  while (isBlank(a) && next());
  while (!isBlank(a)) if (!next()) return by > 0 ? t.length : 0;
  return a;
}

/** { at, goal } after `key` (count times; null when none was typed), or null when it isn't a motion. goal: the column
 *  j and k try to keep. half: lines in half a screen. */
export function motion(t, { at, goal = null }, key, count = null, half = 10) {
  const n = count ?? 1, times = (fn) => { let i = at; for (let k = 0; k < Math.min(n, 5000); k++) i = fn(t, i); return { at: inside(t, i), goal: null }; };
  const lines = (by) => { const col = goal ?? at - lineStart(t, at), a = down(t, at, by); return { at: inside(t, Math.min(a + col, lineEnd(t, a))), goal: col }; };
  switch (key) {
    case "j": case "down": return lines(n);
    case "k": case "up": return lines(-n);
    case "ctrl-d": return lines(half);
    case "ctrl-u": return lines(-half);
    case "pagedown": case "space": return lines(2 * half - 2);
    case "pageup": return lines(2 - 2 * half);
    case "h": case "left": return { at: whole(t, Math.max(lineStart(t, at), at - n)), goal: null };
    case "l": case "right": return { at: inside(t, Math.min(at + n + after(t, at) - at - 1, lineEnd(t, at))), goal: null };
    case "w": return times(word);
    case "b": return times(back);
    case "e": return times(end);
    case "0": return { at: lineStart(t, at), goal: null };
    case "^": return { at: inside(t, blank(t, at)), goal: null };
    case "$": return { at: inside(t, lineEnd(t, down(t, at, n - 1))), goal: 1e9 };
    case "{": return times((t, i) => paragraph(t, i, -1));
    case "}": return times((t, i) => paragraph(t, i, 1));
    case "gg": return { at: inside(t, blank(t, down(t, 0, n - 1))), goal: null };
    case "G": return { at: inside(t, blank(t, count === null ? t.length : down(t, 0, n - 1))), goal: null };
  }
  return null;
}

/** What a cursor or a visual selection ("v" by character, "V" by line) covers. */
export function covers(t, { at, from, mode }) {
  if (!mode) return { start: at, end: t[at] === "\n" ? at : after(t, at) };
  const a = Math.min(at, from), b = Math.max(at, from);
  return mode === "V" ? { start: lineStart(t, a), end: Math.min(t.length, lineEnd(t, b) + 1) } : { start: a, end: after(t, b) };
}

/** Columns a text takes: tabs to their width, letters outside ASCII as two at most. */
export const colsOf = (text, tab) => { let n = text.length; for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (c === 9) n += tab - 1; else if (c > 0x2e80) n++; } return n; };
/** The character under a point in a wrapped line: x in pixels from the text's left, row in lines from its top. */
export function placeAt(text, cuts, tab, char, x, row) {
  const k = Math.max(0, Math.min(cuts.length, Math.floor(row))), end = cuts[k] ?? text.length;
  let at = k ? cuts[k - 1] : 0;
  for (let left = x / char; at < end; at++) { left -= colsOf(text[at], tab); if (left < 0) break; }
  return Math.max(0, Math.min(at, end - 1));
}
/** The first and last character of the word there. */
export function wordAt(text, at) {
  const kind = (c) => (c === undefined || c === "\n" ? -1 : /\s/.test(c) ? 0 : /[\w$]/.test(c) || c > "\x7f" ? 1 : 2), k = kind(text[at]);
  let a = at, b = at;
  while (k >= 0 && a > 0 && kind(text[a - 1]) === k) a--;
  while (k >= 0 && kind(text[b + 1]) === k) b++;
  return [a, b];
}
