// The layout's glass, from the theme in use: the window (sidebar, tab strip) in the
// theme's `chrome`, the panes in its `background`, each at the Glass option's alpha.
// The layout clears `canvas` and `background` (root `colors`) so the window can show
// through, so the theme's own colors come from themes(). Written into the layout
// (layout.set, with the theme in use, which a pick would otherwise lose) only when one changes.
import { checking, layout, layoutOptions, run, settings, theme, themes } from "herdr";

// [window alpha, pane alpha as seen]: the sheet's own alpha is what makes up the difference over the window.
const MODES = { solid: [1, 1], frost: [0.85, 0.92], glass: [0.7, 0.82], clear: [0.5, 0.65] };

const hex = (color, alpha) => color.slice(0, 7).toLowerCase() + Math.round(alpha * 255).toString(16).padStart(2, "0");

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The theme in use, by name, and its own colors.
function current() {
  const s = settings();
  const name = typeof s.theme === "object" && s.theme ? (s.dark ? s.theme.dark : s.theme.light) : s.theme;
  return { pick: s.theme ?? null, colors: themes().find((x) => x.name === name)?.colors ?? theme() };
}

export function applyGlass() {
  if (checking()) return;
  const root = layout(), opts = layoutOptions();
  const { pick, colors: t } = current();
  const sheet = find(root, "sheet"), pane = find(root, "main")?.content?.pane, panel = find(root, "panel");
  if (!sheet || !pane || !panel || !t?.chrome || !t?.background) return;
  const [win, seen] = MODES[opts.glass] ?? MODES.glass;
  const fill = hex(t.background, win >= 1 ? 1 : 1 - (1 - seen) / (1 - win));
  const cards = (opts.pane_gaps ?? "off") !== "off";
  const want = [
    [root, hex(t.chrome, win)],
    [sheet, cards ? null : fill],
    [pane, cards ? fill : null],
    [panel, cards ? fill : null],
  ];
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (want.every(([node, v]) => (node.background ?? null) === v) && same(root.theme, pick)) return;
  for (const [node, v] of want) {
    if (v === null) delete node.background;
    else node.background = v;
  }
  if (pick) root.theme = pick;
  run("layout.set", { layout: root });
}
