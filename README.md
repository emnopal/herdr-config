# Orca Personal

Orca for Herdr with the original status-bar usage strip, no usage bars in the left sidebar, and no Excalidraw tab-bar button or shortcut. Detailed Git Graph opens Werlang’s graph in a full-size tab, reusing the named tab in the current space. Both plugins include Git write actions; use their confirmations carefully. Werlang’s optional cleanup action launches OpenCode. Other Orca features stay in place. The shared tab bar keeps Excalidraw visible in layouts that do not set this option.

The active code-editor layout is `layouts/orca-code.json`; `orca-personal-insights.json` and `orca-personal.json` remain intact and switchable from the command palette (`Cmd+Shift+P`, "layout"). `mods/` holds the bundled plugins, `themes/oled-dark.json` provides the OLED-dark palette, and `keys.json` contains layout-specific shortcuts. No credentials, session logs, or application state are included.

The OLED palette uses black terminals and canvas, near-black chrome, readable gray text, and blue accents. Files and Changes buttons follow the layout’s panel slots, regardless of another machine’s welcome-screen panel preferences.

## Install on another machine

Requires Herdr, Git, Node, and authenticated `gh` for GitHub panels. Optional Orca integrations require their respective CLIs. Back up any existing folders with matching names before copying.

1. Copy `mods/`, `layouts/`, and `themes/` into `~/.config/herdr-app/`, preserving their structure. These folders include third-party dependencies; review existing copies before replacing them.
2. Merge the `layout:orca-code`, `layout:orca-personal`, and `layout:orca-personal-insights` sections from `keys.json` into your app’s `keys.json`, preserving other bindings.
3. Run `rtk proxy herdr-app check ~/.config/herdr-app/mods/<name>` for each copied mod.
4. Run `rtk proxy herdr-app do layout.switch '{"name":"orca-code"}'`.

## Verify

Run `rtk proxy node --test tests/usage.test.cjs` from this folder. Herdr’s checks and a live screenshot verify the native UI; the unit test covers check-mode isolation, polling cooldown, and retained readings after errors.

## Sources

Based on VladTemp27/herdr-orca, with usage presentation and reader adapted from digitaltracer/herdr-plugins, and Better Changes / Better Config from munza/herdr-mods. Licenses and attribution are in `licenses/`; mod-local notices are preserved.

Graph plugins: https://github.com/rabeeh-ta/herdr-git-graph (installed as `sidebar-git-graph`) and https://github.com/werlang/herdr-git-graph (installed as `git-graph`). Upstream documentation is saved in `licenses/`.

Click a local file in Better Files or press Enter on a tree or filter result to edit it in a Herdr tab. Save with Cmd+S / Ctrl+S or the Save button. Right-click and choose **Preview** for the read-only viewer. Set `settings.editOnOpen` to `false` in Better Files' `mod.json` to make that viewer the default again. Remote files open in the viewer by default. Upstream notes that explicitly editing and saving a remote file may reset its permissions.

File Editor shortcuts on Mac:

| Shortcut | Action |
| --- | --- |
| Cmd+S | Save |
| Cmd+F / Cmd+Option+F | Find / Replace |
| Ctrl+G | Go to line or line:column |
| Option+Up/Down | Move selected lines |
| Option+Shift+Up/Down | Duplicate selected lines |
| Cmd+Shift+K | Delete selected lines |
| Cmd+J | Join selected lines, or join the current line with the next |
| Cmd+Shift+D | Duplicate the selection, or duplicate the current line |
| Cmd+/ | Toggle line comments in languages with a supported line-comment prefix |
| Cmd+D | Select the word at the cursor, then jump to its next match |
| Cmd+Shift+L | Highlight matches for the selection or current word in Find |
| Cmd+\ | Split editor right |
| Option+Z | Toggle word wrap |
| Cmd+] / Cmd+[ | Indent / outdent selected lines |
| Cmd+Shift+O | Go to symbol (outline of functions, classes, headings) |
| Cmd+Alt+B | Toggle Git blame view (click a line to jump back to it) |

The editor header shows breadcrumbs: folder segments (click to copy the path) and the symbol at the cursor (click to open Go to Symbol).

File Editor detects tabs and space indentation from the saved file when opening the code buffer. The fallback is two spaces.

The bundled File Editor is based on upstream commit `dca76d006882bfc4f1303bf36ec7ee6cb1cef933`. [Upstream File Editor](https://github.com/werlang/herdr-file-editor)

## Insights

The active layout is now `orca-personal-insights` (`layouts/orca-personal-insights.json`), with Insights immediately after Detailed Git Graph. The original `orca-personal` layout remains available. Both layout shortcut sections are included in `keys.json`.

Installed through the upstream installer from https://github.com/GaganSD/coding-agent-toolkit/tree/main/herdr-insights. It reads local session usage and writes metadata under the app’s `data/insights/`; no network uploads or paid model calls. `mods/insights/` is bundled without the machine-specific `runtime.json`. For another machine, use the upstream installer documented in `licenses/insights/INSTALL.md` to select its Node runtime and register ownership. Do not copy the installed runtime path between machines.

## Better panels

Files now uses Better Files; the Search icon opens Better Search (also Cmd+Alt+P). PRs opens Branch PR; Issues and the sidebar Issues link open Branch Issue. The installed Issues provider is GitHub, preserving this machine’s existing choice. Orca’s sidebar, tab bar, resource meter, status usage and both graph plugins remain in place. Branch PR requires authenticated `gh`; GitHub Issues uses the same login. The bundled helper binaries were built for this Mac; rebuild them using the upstream recipes when installing on a different platform.

## Orca Code (VS Code / Zed mode)

`orca-code` keeps Spaces and Agents pinned in a resizable left sidebar, runs a flush full-bleed editor and terminal center workspace with Insights and API Client launchers beside `+` in the tab bar and terminal `Cmd+Click` file-to-editor jumping (including `:line:column` coordinates), places Detailed Git Graph beside Sync inside Git Controls, and docks resizable **Files** (Explorer with inline filter + New File / New Folder), **Search** (full-height project ripgrep search and replace), **Git**, **Pull Requests**, and **Issues** panels plus bottom utilities (**Automations**, **Agents**, **Add machine**, **Mod settings**, **Settings**) on a far-right vertical activity rail.

| Shortcut | Action |
| --- | --- |
| Cmd+P | Quick Open project files (recent/open first, path tokens, `:line[:col]` jump, Shift+Enter splits right) |
| Cmd+Alt+P | Search everything (files `/`, project text `%`, tabs, agents `@`, commands `>`, PRs `#`, issues `$`) |
| Cmd+Shift+F | Open and focus full-height Project Search and Replace |
| Cmd+Shift+E | Toggle / focus File Explorer |
| Ctrl+Shift+G | Toggle / focus Git Controls |
| Cmd+\ | Split active editor or terminal right |
| Cmd+W | Close tab immediately on clean editor/diff tabs (confirms on unsaved file edits or live terminals) |

## Git Controls

Git Controls is the source-control panel, based on the `git` mod from https://github.com/s16777216/herdr-git. The personal layouts show Git Controls in the toolbar and retain Better Changes for re-enabling. Commit details group files into folders, and clicking a file opens its diff in a main-workspace tab (with a **Unified / Split** diff toggle, **Open file** button, and double-click on any diff line to jump straight to that line in File Editor). Changed files in Source Control and Commit Details also provide hover, right-click, and `o` keyboard actions to open directly in File Editor. The commit box supports multiline commit messages (`Enter` for body lines, `Cmd+Enter` to commit), an **Amend** toggle that prefills the last commit message, a clickable **Stash (N)** pill, and `/` filtering for both changed files and commit history. Upstream docs and license are in `licenses/git-controls/`.

Better Changes is restored to upstream 2.7.0 code and behavior. Only `mod.json` placement remains `none` because the layouts already provide its slot. All custom source-control menus, operation forms and their tests have been removed. Detailed Git Graph remains available from the left sidebar.

## Automations

The Automations CLI and login scheduler remain installed and running with an empty `backend: hc` configuration. Installation notes and an empty configuration template are in `tools/automations/`. No scheduled tasks or agent runs were added.

## Toolbar and sidebar

Detailed Git Graph and Insights now open from the left sidebar. Insights uses the plugin’s original toolbar view, moved into the sidebar without changing its code. PRs and Issues buttons are hidden from the top bar; their plugins and panel blocks remain installed, and the sidebar Issues link still works. The top bar shows Files, Git Controls and Search.

## AI usage on Windows, Linux, and macOS

The usage strip uses Node.js (18+) and the locally authenticated `claude`, `codex`, and `agy` CLIs on all three platforms. Put Node and the CLIs on the PATH visible to Herdr, then restart Herdr after changing PATH. Windows native executables and standard npm CLI shims are supported. Set `HERDR_USAGE_CLAUDE_BIN`, `HERDR_USAGE_CODEX_BIN`, or `HERDR_USAGE_AGY_BIN` to override a CLI location. Install both `usage-limits` and `personal-usage` if using the older personal usage view.

Quota requests read no credentials, send no model prompts, and leave authentication to the CLIs. Codex log fallback follows `CODEX_HOME`, handles spaces in paths, and remains labeled as a dated fallback. A successful Claude reply with no subscription limits is shown as unavailable.

Focused-session details use PID mapping for Claude on Windows. Codex and Antigravity session details are omitted on Windows because reliable open-file inspection is unavailable; quota readings still work. On Linux/macOS the existing session helper needs `sh`, `awk`, `pgrep`, and `lsof`. Other bundled plugins can still have platform-specific requirements, including the helper binaries noted above.

Verify collectors with `node --test tests/usage*.test.cjs` and `herdr-app check mods/usage-limits`.

## Platform support

Windows is tested locally. macOS was tested before these portability changes;
its `open`, `pbcopy`, and Unix process-sampling paths are retained. Linux is
prepared for testing but is not yet verified on a Linux host.

All platforms require Herdr and Node.js 18+ on the PATH visible to Herdr.
Install Git and ripgrep for project operations, and authenticate `gh` for GitHub
panels. On Windows, install Git with its Unix helpers (`sh`, `test`, `env`, `find`).
Git Controls discovers helpers from PATH and beside Git, including MSYS2, and
normalizes MSYS drive paths before native execution. Some other bundled
third-party mods still assume Git for Windows is in Program Files.

Resources uses Node's system information on every platform, Windows CIM process
samples on Windows, and `ps` on macOS/Linux. CPU is normalized across logical
cores; the first Windows sample establishes a baseline. Local Sleep is hidden on
Windows because the bundled hibernation implementation requires Unix signals.
Linux clipboard copying requires `wl-copy` or `xclip`; opening links requires
`xdg-open`. macOS uses the system clipboard and URL opener.

Automations requires a recent herdr-automations CLI supporting `put --entry` and
Windows services. Both the panel and sidebar search PATH, `~/.local/bin`, then
`~/go/bin`, including `.exe` on Windows. Install a native build on each machine;
never copy the macOS binary to Windows/Linux. See tools/automations/README.md.
The scheduler and its tasks are machine-local, not included in this repository.

Optional bundled integrations (Insights runtime, helper binaries, OpenCode
installation, live ports and hibernation) retain platform-specific requirements;
this is not yet a claim that every third-party feature works on all three systems.
Before using Linux, check each installed mod with `herdr-app check`, then test
file editing, project creation, Git actions, resource readings, clipboard, links,
and Automations preview. Test scheduler execution only with a task you intend to run.
