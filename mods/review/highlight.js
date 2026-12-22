// Per-line syntax colors from regexes, for diff rows: no parser, so a frame only lexes the rows on screen.
// A line starts in a state (the closer of an open block comment or triple string, else null).
const KEYWORDS = new Set(("abstract and as assert async await break case catch class const continue def default defer del delete do elif else enum except export extends final finally fn for from func function global go if impl implements import in instanceof interface is lambda let loop match mod mut new nonlocal not or package pass private protected pub public raise readonly return select static struct super switch throw trait try type typeof use var void where while with yield").split(" "));
const CONSTANTS = new Set("false False nil none None null self Self this true True undefined".split(" "));
const SQL = new Set("all alter and as asc between by case cast create cross cte delete desc distinct drop else end exists false from full group having if in inner insert into is join lateral left like limit not null offset on or order outer over partition primary qualify references replace right select set table then true union unique unnest update using values view when where window with".split(" "));
const HASH = new Set(["py", "pyi", "sh", "bash", "zsh", "fish", "yaml", "yml", "toml", "rb", "r", "conf", "cfg", "ini", "tf", "hcl", "nix", "dockerfile", "makefile", "mk", "pl", "ex", "exs", "gitignore", "env", "graphql"]);
const DASH = new Set(["sql", "lua", "hs", "elm"]);
const PLAIN = new Set(["txt", "json", "lock", "csv", "tsv", "svg", "html", "xml", "rst", "log", ""]);
const KEYED = new Set(["yaml", "yml", "toml", "json", "jsonc"]);
const TOKEN = /(\s+)|("""|''')|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)|(\b\d[\w.]*)|([A-Za-z_$][\w$]*)|([^\s\w"'`$]+|\$)/g;

export function language(path) {
  const name = path.split("/").pop().toLowerCase();
  if (name.startsWith("dockerfile")) return "dockerfile";
  if (name === "makefile") return name;
  if (name.startsWith(".env")) return "env";
  return name.includes(".") ? name.split(".").pop() : "";
}

const push = (out, text, kind) => { const last = out.at(-1); if (last && last.kind === kind) last.text += text; else if (text) out.push({ text, kind }); };

function markdown(text) {
  if (/^\s*(#|```|~~~)/.test(text)) return [{ text, kind: "keyword" }];
  if (/^\s*>/.test(text)) return [{ text, kind: "comment" }];
  const out = [];
  let at = 0;
  for (const m of text.matchAll(/`[^`]+`|\*\*[^*]+\*\*|\[[^\]]*\]\([^)]*\)|^\s*(?:[-*+]|\d+\.)\s/g)) {
    push(out, text.slice(at, m.index), "");
    push(out, m[0], m[0][0] === "`" ? "string" : m[0][0] === "[" ? "function" : "keyword");
    at = m.index + m[0].length;
  }
  push(out, text.slice(at), "");
  return out;
}

/** The line as { toks: [{ text, kind }], state }: kind is keyword, constant, string, number, comment, function, type, key or "". */
export function lex(text, lang, state = null) {
  if (!text) return { toks: [{ text: " ", kind: "" }], state };
  if (lang === "md" || lang === "markdown" || lang === "mdx") return { toks: markdown(text), state: null };
  const python = lang === "py" || lang === "pyi", sql = lang === "sql", plain = PLAIN.has(lang);
  const comment = HASH.has(lang) ? "#" : DASH.has(lang) ? "--" : plain ? null : "//";
  const blocks = comment === "//" || sql;
  const out = [];
  let i = 0, m;
  if (state) {
    const end = text.indexOf(state), kind = state === "*/" ? "comment" : "string";
    if (end < 0) return { toks: [{ text, kind }], state };
    i = end + state.length;
    push(out, text.slice(0, i), kind);
    state = null;
  }
  TOKEN.lastIndex = i;
  while ((m = TOKEN.exec(text))) {
    const [all, space, triple, str, num, word, punct] = m, at = m.index, after = at + all.length;
    if (space) { push(out, space, out.at(-1)?.kind ?? ""); continue; }
    if (triple && python) {
      const end = text.indexOf(triple, after);
      if (end < 0) { push(out, text.slice(at), "string"); return { toks: out, state: triple }; }
      push(out, text.slice(at, end + 3), "string"); TOKEN.lastIndex = end + 3; continue;
    }
    if (punct) {
      const c = comment ? punct.indexOf(comment) : -1, b = blocks ? punct.indexOf("/*") : -1;
      if (b >= 0 && (c < 0 || b < c)) {
        push(out, punct.slice(0, b), "");
        const end = text.indexOf("*/", at + b + 2);
        if (end < 0) { push(out, text.slice(at + b), "comment"); return { toks: out, state: "*/" }; }
        push(out, text.slice(at + b, end + 2), "comment"); TOKEN.lastIndex = end + 2; continue;
      }
      if (c >= 0 && (comment !== "#" || at + c === 0 || /[\s;]/.test(text[at + c - 1]))) { push(out, punct.slice(0, c), ""); push(out, text.slice(at + c), "comment"); break; }
      push(out, punct, "");
      continue;
    }
    let kind = "";
    const next = text.slice(after, after + 40);
    if (str || triple) kind = KEYED.has(lang) && /^\s*:/.test(next) ? "key" : "string";
    else if (num) kind = "number";
    else if (KEYED.has(lang)) kind = CONSTANTS.has(word) ? "constant" : /^[\w$.-]*\s*[:=](\s|$)/.test(next) ? "key" : "";
    else if (plain) kind = "";
    else if (sql) kind = SQL.has(word.toLowerCase()) ? "keyword" : next[0] === "(" ? "function" : "";
    else kind = KEYWORDS.has(word) && next[0] !== "=" && text[at - 1] !== "." ? "keyword" : CONSTANTS.has(word) ? "constant" : next[0] === "(" ? "function" : /^[A-Z][a-z]/.test(word) ? "type" : "";
    push(out, all, kind);
  }
  return { toks: out, state };
}

/** Tokens with the characters in ranges ([start, end), sorted) marked `hot`. */
export function mark(toks, ranges) {
  if (!ranges?.length) return toks;
  const out = [];
  let at = 0;
  for (const tok of toks) {
    const end = at + tok.text.length;
    let from = at;
    for (const [a, b] of ranges) {
      if (b <= from || a >= end) continue;
      if (a > from) out.push({ text: tok.text.slice(from - at, a - at), kind: tok.kind });
      const s = Math.max(a, from), e = Math.min(b, end);
      out.push({ text: tok.text.slice(s - at, e - at), kind: tok.kind, hot: true });
      from = e;
    }
    if (from < end) out.push({ text: tok.text.slice(from - at), kind: tok.kind });
    at = end;
  }
  return out;
}

/** Where a text breaks into lines of at most `cols` characters: after a space or punctuation when one is near the end. */
export function breaks(text, cols) {
  const out = [];
  cols = Math.max(4, cols);
  for (let at = 0; text.length - at > cols;) {
    let cut = at + cols;
    for (let i = cut; i > at + cols * 0.6; i--) if (/[\s,;(){}\[\]/.=|&-]/.test(text[i - 1])) { cut = i; break; }
    while (text[cut] === " ") cut++;
    if (cut < text.length) out.push(cut);
    at = cut;
  }
  return out;
}

/** Tokens cut at those places: one list per line. */
export function wrap(toks, cuts) {
  const lines = [[]];
  let at = 0;
  for (const tok of toks) {
    for (let rest = tok.text; rest.length;) {
      const room = (cuts[lines.length - 1] ?? Infinity) - at, text = rest.slice(0, room);
      if (!room) { lines.push([]); continue; }
      lines.at(-1).push({ ...tok, text });
      at += text.length; rest = rest.slice(text.length);
    }
  }
  return lines;
}
