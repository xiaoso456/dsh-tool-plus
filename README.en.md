<div align="center">
  <img width="160" src="assets/icon.png" alt="dsh tool plus icon"><br>
  <img width="240" src="assets/wordmark.png" alt="dsh tool plus">
</div>

<div align="center">

[简体中文](./README.md) | English

</div>

<div align="center">

[![npm version](https://img.shields.io/npm/v/@xiaoso/dsh-tool-plus?logo=npm)](https://www.npmjs.com/package/@xiaoso/dsh-tool-plus)
[![License: MIT](https://img.shields.io/github/license/xiaoso456/dsh-tool-plus)](LICENSE)
[![Node](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-339933?logo=nodedotjs)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-windows%20%7C%20macos%20%7C%20linux-lightgrey)]()

</div>

Essential tools enhancement for DeepSeek Harness: bash takes over the shell work PowerShell used to do, alongside structured read, multi-mode edit, write, full-text search and direct image reading. The core is ported from [Oh My Pi](https://github.com/can1357/oh-my-pi); once installed it takes over the official bash / pwsh / file / search tools.

> ⚠️ **DSH's "Read Only" and "Workspace Write" permission modes have no effect on this plugin.**
> Its `bash`, `write`, `edit` and `ast_edit` tools can change files outside the workspace, without asking first.

![dsh tool plus: dsh on Windows, now with bash and common Linux commands](./assets/hero.en.png)

## Installation

> ⚠️ **Restart dsh after the first install and after every upgrade.**

### Requirements

- **dsh**: `>=0.3.0-0 <0.4.0-0` (0.3.x only, pre-releases included; interfaces may change)
- **Node.js** `^24.22.3 || >=26.13.1`
- **Git Bash** (recommended on Windows): bash itself is built into the plugin; Git Bash adds common programs beyond the built-in commands (such as `git`, `ssh`, `less`)

### Web

```sh
dsh plugin --profile web add @xiaoso/dsh-tool-plus
```

### Desktop

Install from the app's plugin page by entering the package name `@xiaoso/dsh-tool-plus`.

## Features

### Shell

- **bash**: powered by Oh My Pi `omp-shell` (mostly compatible with Bash 5.3 syntax) with built-in `ls`, `grep`, `sed`, `awk`, `perl`, `jq`, `strings` and more — no reliance on system binaries of the same name
  - Paired with the standalone `dsh-cmds` fallback CLI covering 18 commonly missing utilities (`zip`, `tree`, `bc`, `gzip`/`zstd`/`xz`, `envsubst`, `hexdump`/`hd`, `uuidgen`, `rev`, `free`, etc.) without shadowing user-installed versions ([details](docs/shell-commands/README.md))
  - The working directory follows `cd` across calls
  - Verbose logs (git/npm/cargo…) are condensed; overlong output keeps only head and tail, with the full content written to disk for later retrieval
  - Long-running commands move to the background
  - Optionally intercepts `cat`, `grep`, `find` and `sed -i` to steer the model toward the dedicated tools (off by default)
- **Safe delete**: `rm` moves files to the system trash by default, so accidental deletes are recoverable; use `command rm` for a real delete

### Files

- **read**: precise line-range reading (`:N-M`, `:raw`, multiple ranges)
  - Large code files return a structural summary by default, with details expanded on demand
  - zip/tar archives, SQLite, notebooks and PDFs read directly
  - PNG / JPEG / WebP / GIF images read directly and scaled down when oversized
  - Fetches web content (including images embedded in the page); SPA sites are fetched through local browser rendering
- **write**: creates or overwrites a file
- **edit**: `replace` by default, with `patch` / `apply_patch` / `hashline` / `sloppy` modes also supported; uniqueness validation, fuzzy matching tolerant of whitespace differences

### Search

- **grep / glob**: full-text search and filename matching; mtime sorting, context lines and configurable ignore rules
- **ast_grep / ast_edit** (optional): syntax-tree based structural search and rewrite, enabled in settings

### Conversation compaction

- **Optional, off by default**: turn it on under Settings → Tool Plus → Compaction, and this plugin's two presets, plus any other preset you switched on, compact conversations the Oh My Pi way instead of the official one
  - Three methods, tried in order: handoff document, separate summary, moving old outputs out
  - Summaries are written in the background ahead of time and swapped in when needed
  - When a file is read several times, only the latest read is kept
  - The trigger point, how much recent content stays, and the summary model are configurable ([details, in Chinese](docs/reference/compaction.md))

### Settings and presets

- **Command panel**: choose, per command, the plugin's built-in, the system program, or an executable of your own
- **agent presets**: Standard enhanced and PTC (Code Mode)

## Usage

### Presets

| Preset | Base | What it is |
|---|---|---|
| **Tool Plus 标准增强版** | official standard | everything in standard mode, with the file/shell toolset swapped for this plugin |
| **Tool Plus PTC 增强版** | official PTC (Code Mode) | same, but composing multi-step operations through Code Mode's `run_code` |

Once the plugin is installed, pick one from the preset list. When the official preset has an update, or you changed one of these two yourself, Settings → Tool Plus → Global → Presets shows an "Update" button that brings it to the latest version; you can view the changes first.

**Other presets can use this plugin's tools too**, whether they come with another plugin or are your own (the ones built into DSH are left alone; use the two above instead): on the same page, unfold "Use this plugin's tools in other presets", switch one on and save. The shell, file and search tools and the compaction are replaced with this plugin's; everything else stays. Switching off restores the preset, and your own changes to it are kept.

New sessions use a changed preset right away; sessions that are already open get it after a DSH restart.

### Settings

All under Settings → Tool Plus:

- **Command panel** (Bash → Commands): lists every command bash can run and where it comes from; point each one at the plugin's built-in, the system program, or an executable you pick. Changes apply to the next shell
- **Shell init** (Bash → Shell init): a script run each time a shell is created; edit, test-run or reset it
- **Compaction**: whether this plugin takes over compaction, with which methods, when, and how often a failed request is retried. If a preset still uses the official compaction, this page asks you to choose "Repair" under Presets

## Performance

> **The only meaningful token saving is in Muse standard mode (−18.6%); Muse PTC is flat and both DeepSeek modes are slightly higher, while final context is shorter in all four model/mode combinations.**

Full tables, forecast chart and within-group comparisons: [Performance and comparison](docs/benchmark/performance.en.md).

## Notes

- No standalone `pwsh` tool: shell work is handled by the more capable `bash`
- **bash state**: by default each command gets its own shell and only the working directory follows `cd`; set `autoBackgroundMs` to `0` to share one persistent shell, where exported variables, aliases and shell functions carry over. The change applies immediately — the description the model sees is rewritten with it, no restart.
- Presets showing "failed to load": the plugin is too old (0.1.19 or earlier), upgrade it; if the official presets changed after that, click "Update" under Settings → Tool Plus → Global → Presets
- `~/.dsh/.agent-presets` is where older versions of DSH kept presets; the current DSH no longer reads it. Before deleting it, check whether it holds presets you wrote yourself
- Pointed a command at the wrong program in the command panel: change it back there, or delete `$DSH_HOME/tool-plus/commands.json` to return to the defaults

**Safe rm sends deleted files to the system trash.** Where they land, and whether you can see them:

| | Windows | macOS | Linux |
|---|---|---|---|
| **Location** | Recycle Bin | Trash `~/.Trash` | `$XDG_DATA_HOME/Trash`; defaults to `~/.local/share/Trash` |
| **Another volume / external disk** | That volume's Recycle Bin | That volume's `.Trashes` | `.Trash-<uid>` at that mount point |
| **Visible in the OS trash** | Yes | Yes | Same volume: yes; another volume: open that location |
| **File name** | Unchanged | Unchanged | A UUID; the original name comes from `.trashinfo` |
| **Put back** | Yes | Yes | Depends on the file manager |
| **Implementation** | Shell API | System API | Third-party XDG implementation |
| **Known limits** | No Recycle Bin on network drives | Requires macOS 10.12+ | Some desktops do not list it — restore from the location above |

## License

[MIT](LICENSE); third-party component licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
