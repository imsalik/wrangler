/** The file and line a clicked link names, or null: file: and editor links, #L12 and :12:3 endings, paths relative to cwd. */
export function placeOf(link, cwd) {
  let text = link.kind === "url" ? link.url : link.raw;
  const editor = /^(?:vscode(?:-insiders)?|cursor|windsurf|zed):\/\/file(\/.*)$/i.exec(text);
  if (link.kind === "url" && !editor) return null;
  const uri = editor || /^file:/i.test(text);
  text = editor ? editor[1] : text.replace(/^file:\/\/[^/]*/i, "");
  const end = /(?:#L?(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:(\d+)(?::\d+)?(?:-\d+)?)$/.exec(text);
  let path = link.path ?? null;
  if (!path) {
    path = end ? text.slice(0, end.index) : text;
    if (uri) try { path = decodeURIComponent(path); } catch {}
    if (path[0] !== "/") { if (!cwd || /^[~\w+.-]+:/.test(path) || path[0] === "~") return null; path = `${cwd}/${path.replace(/^\.\//, "")}`; }
  } else if (end && uri && path.endsWith(end[0])) path = path.slice(0, -end[0].length);
  return { path, line: link.line ?? (+(end?.[1] ?? end?.[2] ?? 0) || null) };
}
