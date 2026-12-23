# wrangler reference

The details behind the [README](../README.md).

## Commands

Every action is a `projects.*` command, usable in `keys.json` or with `herdr-app do <command>`.

| Command | Does |
|---|---|
| `projects.pick` | projects picker |
| `projects.compose[:id[\|where]]` | New agent dialog; `where` is `local` or `worktree` |
| `projects.switch` / `projects.switch-last` | agent switcher / flip to the previous agent without the popup |
| `projects.goto` | space switcher: search spaces by name, worktrees nested under their repo (prefix `o`) |
| `projects.wt-open[:spaceId]` | Open worktree dialog for a space, default the focused one (prefix `w`) |
| `projects.peek:terminal` / `projects.peek-go` / `projects.peek-close` | peek at a terminal over the window / go to the peeked one / close the peek |
| `projects.history[:query[\|messages]]` | past Claude conversations, searching `query` (`messages`: inside your messages; `@x`: the project picker filtered by `x`) |
| `projects.resume:<json>` | resume a conversation, `{"id", "cwd", "title"?, "home"?}`: `claude --resume` (with the transcript's last `permissionMode`; bypass as `--dangerously-skip-permissions`) in a new tab of the space at `cwd`, or at `home` when `cwd` is gone |

Any command that opens a menu (`space-menu`, `row-menu`, `agent-menu`, `menu`, `new-menu`) takes an `@x,y` suffix (window px, e.g. `projects.agent-menu:t7@120,340`) and opens the menu there; the sidebar sends the click position.
| `projects.worktree[:id]` | new worktree dialog; no id: the focused space's repo |
| `projects.wt-create:id\|branch[\|base]` | make and open a worktree, no dialog; base `HEAD` or `<remote>/<branch>` |
| `projects.save[:id]` | save the focused space's layout to its project (or to `id`) |
| `projects.add[:folder]` / `projects.add-folder` | add the focused space (or `folder`) / pick a folder |
| `projects.open:id` / `projects.open-new:id` | open a project / always in a new space |
| `projects.menu:id` | a project's menu (also right-click a project in the `+` menu): Open, Open new space anyway, Open in new worktree, Save layout here, Clear layout, Remove project |
| `projects.clear:id` / `projects.remove:id` | drop a project's saved layout / remove the project |
| `projects.new-menu` | the new space / project menu (the + on the sidebar's Spaces header) |
| `projects.agent-start:<json>` | start an agent with no dialog (below) |
| `projects.branch-name:id\|prompt[\|model[\|timeout]]` | show the branch name the hook would pick for a prompt |
| `projects.refresh[:folder]` | reread the cached git checkouts in `folder` (all without one); the rename hook runs it |

```
projects.agent-start:{"id":"myapp","where":"worktree","base":"origin/main","branch":"","agent":"claude","prompt":"fix the login bug"}
```

`agent` is an agent key from Herdr's programs, or `"none"`. `prompt` is optional and becomes the agent's first message.

Bind commands rather than `mod.open:projects-ui`: an overlay opened by a closing overlay doesn't show.

## projects.json

`~/.config/herdr-app/data/projects/projects.json`. Watched, so edits apply at once (the Agents list rereads it every 30 s).

### settings

| Field | Default | What it does |
|---|---|---|
| `worktreeRoot` | `~/.herdr/worktrees` | Worktrees go to `<worktreeRoot>/<repo>/<branch>` (slashes in the branch become dashes). |
| `branchPrefix` | `wr` | Temp branches are `<branchPrefix>/<8 hex>`. |
| `remote` | `origin` | The remote whose branches are offered as bases and fetched. |
| `naming.enabled` | `true` | `false` turns automatic branch names off. |
| `naming.model` | `haiku` | The Claude model that names branches. |
| `cache.ttl` | `60` | Minutes Claude's prompt cache lives after its last reply (the Agents list's cooling and cold marks). |
| `cache.warn` | `10` | Minutes before `cache.ttl` that an agent shows as cooling, with a toast. |

### projects

| Field | What it does |
|---|---|
| `id` | The key used by `projects.*` commands. Made from the folder name. |
| `name` | Shown in menus, the picker and agent rows. |
| `folder` | The repo or folder the project opens (`~` allowed). |
| `machine` | A Herdr machine name for a project on another machine; `null` is this computer. |
| `defaultBase` | The base a new worktree defaults to: `HEAD` or `<remote>/<branch>`. Set from `origin/HEAD` when added. |
| `worktreeRoot`, `branchPrefix`, `remote` | Per-project overrides of `settings`. |
| `layout` | The tabs the project opens with, set by Save layout; `null` opens one shell (or only the agent, from New agent). Each tab is `{ name, root }`; a root is `{ "pane": { "argv": [...] or null, "cwd": "." } }`, `{ "pane": { "mod": ..., "props": ... } }` or `{ "split": "row" or "column", "children": [...] }` with optional `weight`s. |

## Prefix

The prefix opens on whatever key you bind to `mod.open:prefix`. The next key runs its action.

### config.json

`~/.config/herdr-app/data/prefix/config.json`, read on every open:

```json
{
  "show": "bottom",
  "defaults": true,
  "groups": [{ "title": "Git", "after": "Panes", "items": [{ "show": "⇧G", "label": "lazygit", "bind": { "shift-g": "mod.open:popup-lazygit" } }] }],
  "mods": { "projects": { "shift-a": null, "a": "projects.compose" } }
}
```

| Field | What it does |
|---|---|
| `show` | `bottom` (every group in columns at the bottom, default), `top` (the same at the top), `side` (one long list, bottom right), `hint` (a small tag with your prefix key) or `off` (nothing shown; keys still work). |
| `defaults` | `false` drops Herdr's command groups ([`mods/prefix/defaults.json`](../mods/prefix/defaults.json)). |
| `groups` | Your own groups. A group with an existing title replaces it (empty `items` hides it). A new one goes after the group named in `after`, else last. |
| `mods` | Per mod folder: rebind (`"a": "projects.compose"` moves that action to `a`) or hide (`null`) that mod's prefix keys. |

A key bound twice goes to `groups` first, then the defaults, then mods. Items that open a mod that isn't installed are left out.

### A mod's prefix.json

Any installed mod can add a group with `mods/<name>/prefix.json` (wrangler's is [`mods/projects/prefix.json`](../mods/projects/prefix.json)). Mods with the same title share one group.

```json
{ "title": "Popups", "items": [
  { "show": "⇧G", "label": "lazygit", "bind": { "shift-g": "mod.open:popup-lazygit" } },
  { "show": "t", "label": "Shell", "run": "mod.open:popup-shell" }
] }
```

`show` is the keycap text (a space makes two caps), `bind` maps keys to `keys.json` actions, a lone `run` binds `show` itself. Groups go by `order`, lowest first (default 50). A file can also be a list of groups.

A mod whose view takes the keyboard can have the pane keys too: while it does, it sets `globalThis.__keyboard` to `{ mod, at: performance.now() }`, and gets `<mod>.prefix:<action>` for a `pane.*` key, or `<mod>.prefix` when the prefix was dismissed.

## Files and Changes

Both show the folder of the focused pane (its live folder, so a pane that moves into a worktree shows that worktree) and refresh as files change. Hover a branch name in Changes to see which checkout it is.

| Command | Does |
|---|---|
| `review.files`, `review.changes` | Opens that view, or closes the panel when it is showing. |
| `review.panel` | The same for whichever of the two was open last. |
| `review.zoom`, `review.close`, `review.left` | Full screen, close, or go to the pane on the left when the panel has the keyboard; else `pane.zoom`, `pane.close`, `pane.go`. |
| `review.pick[:text]` | The Open a file dialog. |
| `review.open:{"path": "/a/b.py", "line": 12}` | Opens a file in Files at a line. |

Press `?` in either view for its keys.

The panel takes the prefix's pane keys like a pane: `h` goes to the pane beside it and `l` comes back, `z` gives it the full screen, `x` closes it. Esc after the prefix keeps the keyboard there. Full screen ends when another pane or tab is chosen.

**Changes**

| Key | Does |
|---|---|
| `j` `k`, `⇧J` `⇧K` | Move by line; with shift, stretch the selection |
| `n` `p` | Next, previous file |
| `ctrl-d` `ctrl-u`, `g` `⇧G` | Half a page; top, bottom |
| `v`, `x`, `⇧X` | Mark viewed and go on; fold the file; fold all |
| `c`, `⇧C`, `s` | Comment on the line or selection; list pending comments; send them all to the agent |
| `o`, `y` | Open the file in Files; copy |
| `tab`, `b`, `⇧B` | Uncommitted or Branch; pick the base; switch branch |
| `l` | List the branch's commits to show one (`j` `k`, enter) |
| `u`, `w`, `i` | Side by side; wrap; ignore whitespace |
| `t`, `/`, `f`, `r` | File tree; filter files; full screen; refresh |
| `q` | Close the panel, back to the terminal |

A branch switch is a plain `git switch`: when git refuses (uncommitted changes in the way) its message shows and nothing changes. Picking a branch marked **worktree** shows that worktree instead, in both views, until you click its label (or press `esc`) or the pane changes folder. Comments sent from there name the worktree.

**Files**

| Key | Does |
|---|---|
| `h` `j` `k` `l`, `w` `b` `e`, `0` `^` `$`, `{` `}`, `gg` `⇧G`, `ctrl-d` `ctrl-u`, `zz` | Move as in vim, with counts (`12j`, `40⇧G`) |
| `v` `⇧V`, `y` `yy` | Select letters or lines; copy the selection or the line |
| `/`, then `n` `⇧N` | Find in the file, next and previous match, `esc` ends it |
| `c`, `⇧C`, `s` | Comment on the line or selection; list pending comments; send them |
| `n` `p`, `o`, `r` | Next, previous change; show what it replaced; put that back |
| `i`, `esc`, `cmd-s` | Edit (a plain editor, not vim); back to reading; save |
| `t` or `⇧B`, `tab` | Open or close the tree; move between tree and code |
| `[` `]`, `x` | Previous, next tab; close it |
| `d`, `m` | The file in Changes; rendered or source, for Markdown |
| `⇧W`, `f`, `⇧Y`, `cmd-f` | Wrap; full screen; copy the path; find |
| `q` | Close the panel, back to the terminal |

In the tree: `j` `k` move, `l` `h` open and close folders, enter opens a file, `space` shows it and stays in the tree, `/` searches all files. Pending comments: `j` `k`, enter edits, `x` removes.

Changed lines are colored against the same base Changes shows. Rendered Markdown shows no colors: `m` switches to its source for them. A single click in the tree opens a preview tab that the next click reuses.

**File links.** A cmd-click (ctrl-click on Linux) on a path or `file://` link opens the file in Files at its line: `src/a.py:12`, `#L12` and `vscode://file/...` links work. Folders, missing files, HTML, PDFs, archives, office files, audio and video open in their usual app.

## History

`projects.history` (the clock on the Agents header, prefix `r`) lists past Claude conversations, newest first: interactive ones only (not `claude -p` or SDK runs), not ones running now, and not under a folder in `data/projects/history-ignore`.

- Typing searches titles, last prompt, folder and branch: every word must match, ignoring case, spaces and punctuation, and a word's letters in order in the title also count. Best matches first, then newest. ⌃↵ searches inside your own messages instead (slower: it reads whole transcripts).
- Project chips: All, Other (outside every project), the focused space's project, then your recent picks; "N more" or `@` lists every project. A project includes its worktrees, deleted ones too. Tab cycles the chips.
- ↵ resumes. A conversation whose folder is gone opens in its project's folder (else `~`); Claude finds it from any folder.

`mods/projects/history.sh` does the reading: it keeps one line per transcript in `data/projects/history.tsv` and on each run reads only transcripts that changed since (their last 64 KiB), so a search takes tens of milliseconds after the first run.

## Branch renaming

1. New agent with New worktree and an empty Branch creates `<branchPrefix>/<8 hex>` and marks it in git config (`branch.<name>.wranglerTemp`).
2. Claude started by wrangler gets `--settings ~/.config/herdr-app/data/projects/claude-settings.json` (generated on the first launch). It adds a `UserPromptSubmit` hook running [`mods/projects/hooks/rename-branch.sh`](../mods/projects/hooks/rename-branch.sh). Your own Claude settings are not touched, and `claude` started by hand never renames.
3. On the first real prompt (not empty, not a `/command`) on a marked branch, the hook returns at once and, in the background, asks the naming model for `<type>/<slug>`, adds `-2`, `-3` on a clash, runs `git branch -m`, clears the mark, and renames the space if it still has its default name (in the window whose data folder it was given). A reply that is the prompt's own `type` or `slug` placeholder counts as a failure. The folder stays where it is. If naming fails, the temp name stays.

The prompt is [`mods/projects/naming-prompt.txt`](../mods/projects/naming-prompt.txt), or `data/projects/naming-prompt.txt` when that exists. If the hook is missing or not executable, wrangler shows a toast and launches Claude without it.

## Files written

- `~/.config/herdr-app/data/projects/projects.json`: your projects.
- `~/.config/herdr-app/data/projects/claude-settings.json`: generated, points at this clone's hook.
- `~/.config/herdr-app/data/projects/history.tsv`: the history's cache of Claude transcripts (safe to delete).
- `<worktreeRoot>/<repo>/<branch>`: worktrees.
- `${XDG_STATE_HOME:-~/.local/state}/wrangler/rename.log`: hook failures; `locks/` beside it holds once-per-worktree markers, pruned after 30 days.
- `~/.config/herdr-app/mods/review/.cache/`: copies of the last 60 pictures shown (safe to delete).
- Herdr's per-mod storage: open file tabs, unsaved drafts, viewed marks, the switcher's focus history, the Agents list's pins.

## What it runs

`git` (including `git fetch` for a remote base), `claude -p` for branch names (network), `hc` (background reads), `herdr-app` (from the hook, to rename spaces) and small shell helpers (`sh`, `readlink`, `mkdir`, `test`, `sleep`; for the history `ls`, `tail`, `awk`, `grep`, `sort`, `xargs`, reading `~/.claude`). Files and Changes run one `perl` process per read, which runs `git` in the pane's folder; reads never write under `.git`. Only switching a branch and saving a file change anything.

## Layout

[`layouts/wrangler.json`](../layouts/wrangler.json) is a copy of Herdr's `main` layout (0.1.20) with `my-spaces` and `my-agents` in the sidebar, `my-tabs` (Herdr's `sheet-tabs`, its active tab filled with the sheet's color) over the panes, `my-pane` (Herdr's `sheet-pane` header) on each pane, `review` in the panel (Files and Changes), and two hidden 0px blocks, `projects` and `review`, that run the commands. Don't add a second `projects` block or another `review` one with `"view": "host"`: commands would run twice. `"link_handlers": ["review"]` opens file links in Files; remove it to keep the usual app. The edits in the copied mods are marked `// personal:` so they can be reapplied to newer Herdr versions.

### Settings > Look

While wrangler is the layout, its card in Settings > Look has these options, saved in `settings.json` under `layouts.wrangler`:

| Option | Values | Does |
|---|---|---|
| Glass | Solid, Frost, **Glass**, Clear | How much of the desktop shows through, with any theme: the sidebar and tab strip in the theme's sidebar color, the panes in its terminal color, a little denser. No glass theme needed. |
| Pane gaps | **Off**, 4, 8, 12 | Off: the tab's panes share one rounded sheet. A gap: each pane and the Files / Changes panel is its own rounded card. |
| Sidebar button | **Fold to rail**, Hide | What the sidebar button in the brand row does. Hidden, a button at the start of the tab row brings it back. |
| Space marks | **Letter**, Color | A space's mark in the Spaces list: a colored square with its first letter, or a color square (hollow when it isn't a saved project). |
| Helpers | **Folded**, Show | Whether an agent's Claude sub-agents start folded in the Agents list. Your own folds stay for the session. |
| Status bar | **Off**, On | Herdr's status row under the panes: machine, branch and agent count. |

The glass colors come from the theme in use: the `projects` host writes them into the installed `layouts/wrangler.json` (and the theme you picked, as its `theme`) whenever the theme or Glass changes.
