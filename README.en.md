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

Enhanced base tools for DeepSeek Harness, ported from [Oh My Pi](https://github.com/can1357/oh-my-pi). A built-in bash replaces PowerShell, alongside structured read, multi-mode edit, write, full-text search, direct image reading and safe delete. It also supports asynchronous pre-compaction: summaries are written ahead of time in the background, so long conversations rarely have to wait.

Once installed, pick one of its [two presets](#presets) to swap the official bash / pwsh / file / search tools for this plugin's.

> ⚠️ **DSH's "Read Only" and "Workspace Write" permission modes have no effect on this plugin.**
> Its `bash`, `write`, `edit` and `ast_edit` tools can change files outside the workspace, without asking first.

![dsh tool plus: dsh on Windows, now with bash and common Linux commands](./assets/hero.en.png)

## Installation

> ⚠️ **Restart dsh after the first install and after every upgrade.**

### Requirements

- **dsh**: `>=0.4.0-0 <0.5.0-0` (0.4.x only, pre-releases included; interfaces may change). On dsh 0.3.x only the old `@xiaoso/dsh-tool-plus@0.4.0-beta.7` works, and it gets no further updates
- **Node.js** `^24.22.3 || >=26.13.1`
- **Git for Windows** (recommended, not required): bash is built into the plugin and does not run on it; once installed, programs beyond the built-in commands (such as `git`, `less`, `chmod`, `split`) are taken from it automatically

### Web

```sh
dsh plugin --profile web add @xiaoso/dsh-tool-plus
```

### Desktop

Install from the app's plugin page by entering the package name `@xiaoso/dsh-tool-plus`.

## Features

### Shell

- **bash**: powered by Oh My Pi `omp-shell` (mostly compatible with Bash 5.3 syntax) with built-in `ls`, `grep`, `sed`, `awk`, `perl`, `jq`, `strings` and more — no reliance on system binaries of the same name
  - Fills in 21 commands such as `zip`, `unzip`, `tree`, `bc`, `gzip`, `xz` and `zstd` when the system lacks them, never shadowing the ones you installed ([list, in Chinese](docs/shell-commands/README.md))
  - The working directory follows `cd` across calls
  - Verbose logs (git/npm/cargo…) are condensed; overlong output keeps only head and tail, with the full content written to disk for later retrieval
  - Long-running commands move to the background; the model can name a pattern and is told as soon as it shows up in the background output
  - Commands left running with `cmd &` can also be viewed and stopped, and the model is told when they finish
  - Optionally intercepts `cat`, `grep`, `find` and `sed -i` to steer the model toward the dedicated tools (off by default)
- **Safe delete**: `rm` moves files to the system trash by default, so accidental deletes are recoverable; use `command rm` for a real delete

### Files

- **read**: precise line-range reading (`:N-M`, `:raw`, multiple ranges)
  - Large code files return a structural summary by default, with details expanded on demand
  - zip/tar archives, SQLite, notebooks, PDFs and Office files (docx / xlsx / pptx) read directly
  - PNG / JPEG / WebP / GIF images read directly and scaled down when oversized; a page of a scanned PDF can be read as an image
  - Fetches web content (including images embedded in the page); SPA sites are fetched through local browser rendering
- **write**: creates or overwrites a file
- **edit**: `replace` by default, with `patch` / `apply_patch` / `hashline` / `sloppy` modes also supported; uniqueness validation, fuzzy matching tolerant of whitespace differences

### Search

- **grep / glob**: full-text search and filename matching; mtime sorting, context lines and configurable ignore rules
- **ast_grep / ast_edit** (optional): syntax-tree based structural search and rewrite, enabled in settings; `ast_edit` shows the model a preview first and writes only once it confirms

### Conversation compaction (optional)

When a long conversation is about to run out of room, the older part is compacted and the conversation goes on, in place of the official compaction. Off by default; turn it on under Settings → Tool Plus → Compaction.

- **Summaries are written in the background**: one is prepared shortly before it is needed and swapped in at the trigger point, so there is usually no wait
- **Three methods**, tried in order: when one fails the next takes over. Reorder them, or switch any of them off

  | Method | What it does | Uses a model |
  |---|---|---|
  | Handoff document (`handoff`) | The model continues the conversation with a document of goal, progress and next steps | Yes, the session's |
  | Separate summary (`soft`) | A separate request turns the older conversation into a summary | Yes, your choice |
  | Move old output out (`shake`) | Old, long tool outputs move to a file, leaving a short note | No |

- **Says where the full history is**: when compacting, the path of the session log file and a search command are written at the end of the summary, so the model can search the file with bash and find the original text when a detail is missing; on by default, can be switched off
- **Repeated reads are cleaned up**: when a file is read several times, only the latest read is kept
- The trigger point, how much recent content stays and how often a failed request is retried are configurable ([details, in Chinese](docs/reference/compaction.md))

## Usage

### Presets

| Preset | Base | What it is |
|---|---|---|
| **Tool Plus 标准增强版** | official standard | everything in standard mode, with the file/shell toolset swapped for this plugin |
| **Tool Plus PTC 增强版** | official PTC (Code Mode) | same, but composing multi-step operations through Code Mode's `run_code` |

Once the plugin is installed, pick one from the preset list. When the official preset has an update, or you changed one of these two yourself, Settings → Tool Plus → Global → Presets shows an "Update" button that brings it to the latest version; you can view the changes first. If a preset shows as failed to load after an upgrade, click "Update" as well.

**Other presets can use this plugin's tools too**, whether they come with another plugin or are your own (the ones built into DSH are left alone; use the two above instead): on the same page, unfold "Use this plugin's tools in other presets", switch one on and save. The shell, file and search tools and the compaction are replaced with this plugin's; everything else stays. Switching off restores the preset, and your own changes to it are kept.

**Official tools in these two presets can be switched off**: "Official tools", below "Presets", has a switch for each kind of tool; the list follows the DSH version you run. Scheduled tasks and plugin management are off by default, because their descriptions are long: that saves about 7,000 tokens per request in the PTC preset and 1,600 in the standard one. Switch them on to let the model create scheduled tasks or install plugins. Changes go to new sessions.

New sessions use a changed preset right away; sessions that are already open get it after a DSH restart.

### Settings

All under Settings → Tool Plus, and also in the Settings tab of this plugin's page under Plugins; both edit the same settings:

- **Command panel** (Bash → Commands): lists every command bash can run and where it comes from; point each one at the plugin's built-in, the system program, or an executable you pick. Changes apply to the next shell
- **Shell init** (Bash → Shell init): a script run each time a shell is created; edit, test-run or reset it
- **Compaction**: applies to the two Tool Plus presets and to the others you switched on. If a preset still uses the official compaction, this page asks you to choose "Repair" under Presets

## Performance

Measured with 0.3.0 betas: the only meaningful token saving is in Muse standard mode (−18.6%); Muse PTC is flat and both DeepSeek modes are slightly higher, while final context is shorter in all four combinations. 0.4 has not been measured yet.

Full tables and within-group comparisons: [Performance and comparison](docs/benchmark/performance.en.md).

## Notes

- No standalone `pwsh` tool: shell work is handled by the more capable `bash`
- **bash state**: the commands of a session share one shell, so the working directory, exported variables, aliases and shell functions carry over between calls. Sessions do not affect each other, and a closed session or a DSH restart starts over. While another command is running, in parallel or in the background, a command gets a copy of that shell and carries back what it set. With "Wrap commands in bash -c" on, the variables, aliases and functions a command sets are not kept.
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
