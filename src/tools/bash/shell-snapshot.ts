/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * Shell environment snapshot for preserving user aliases, functions, and options.
 *
 * Creates a snapshot file that captures the user's shell environment from their
 * .bashrc/.zshrc, which can be sourced before each command to provide a familiar
 * shell experience.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeLogger } from "../shared/logger.ts";

// Read the shell helper script at module load.
// In dev the file sits next to this source file; in the bundled lib/ layout
// copy-assets.mjs places it next to the bundled runtime entry, so
// `new URL('.', import.meta.url)` resolves in both.
function loadFnEnvHelper(): string {
	const candidates = [
		path.join(fileURLToPath(new URL(".", import.meta.url)), "shell-snapshot-fn-env.sh"),
		path.join(path.dirname(process.execPath), "shell-snapshot-fn-env.sh"),
	];
	for (const candidate of candidates) {
		try {
			return fs.readFileSync(candidate, "utf-8");
		} catch {
			// try next candidate
		}
	}
	throw new Error(`shell-snapshot-fn-env.sh not found. Tried:\n${candidates.join("\n")}`);
}
const fnEnvHelper = loadFnEnvHelper();

const cachedSnapshotPaths = new Map<string, string>();
const SNAPSHOT_TIMEOUT_MS = 2_000;

/**
 * Characters that force brush's primitive alias expander down a path it does
 * not implement. brush-core resolves aliases via `value.split_ascii_whitespace()`
 * (`crates/vendor/brush-core/src/interp.rs:1500`, tracking
 * https://github.com/reubeno/brush/issues/57): the resulting pieces are dropped
 * into argv verbatim instead of going through the shell parser. Any alias body
 * containing subshells `(...)`, pipes `|`, redirections `<` `>`, separators
 * `;` `&`, or command substitutions `` ` `` turns the first whitespace-split
 * piece into the command name and produces `command not found: (alias;` style
 * failures (issue #3234, Fedora's default `which` alias is the canonical case).
 *
 * Until brush implements proper alias parsing we drop these from the snapshot;
 * brush then falls through to whatever lives on `PATH`, which is what the user
 * actually expected when they invoked `which` / `ls` / etc.
 */
const BRUSH_INCOMPATIBLE_ALIAS_BODY = /[()|&;<>`]/;

/** Matches `alias -- NAME='VALUE'` lines emitted by `generateSnapshotScript`. */
const SNAPSHOT_ALIAS_LINE = /^alias -- ([^\s=]+)='(.*)'\s*$/;

/**
 * Strip alias definitions brush's whitespace-only expander cannot execute.
 *
 * Returns the rewritten snapshot plus the list of dropped alias names so the
 * caller can surface them in the debug log.
 */
export function sanitizeSnapshotForBrush(content: string): { content: string; dropped: string[] } {
	const dropped: string[] = [];
	const lines = content.split("\n");
	const out: string[] = [];
	for (const line of lines) {
		const m = line.match(SNAPSHOT_ALIAS_LINE);
		if (m) {
			// Decode the bash-quoting escape `'\''` → `'` so we test the real value.
			const value = m[2].replace(/'\\''/g, "'");
			if (BRUSH_INCOMPATIBLE_ALIAS_BODY.test(value)) {
				dropped.push(m[1]);
				continue;
			}
		}
		out.push(line);
	}
	return { content: out.join("\n"), dropped };
}

/**
 * Apply {@link sanitizeSnapshotForBrush} to the freshly generated snapshot
 * file. Best-effort: I/O failures here must not poison `getOrCreateSnapshot`.
 */
function scrubSnapshotInPlace(snapshotPath: string): void {
	try {
		const raw = fs.readFileSync(snapshotPath, "utf8");
		const { content, dropped } = sanitizeSnapshotForBrush(raw);
		if (dropped.length === 0) return;
		fs.writeFileSync(snapshotPath, content);
		runtimeLogger().debug("shell-snapshot: dropped brush-incompatible aliases", { dropped });
	} catch (err) {
		runtimeLogger().debug("shell-snapshot: scrub failed", { err: String(err) });
	}
}

function sanitizeSnapshotEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
	const sanitized = { ...env };
	delete sanitized.BASH_ENV;
	delete sanitized.ENV;
	return sanitized;
}

/**
 * Get the user's shell config file path.
 *
 * Honours `env.HOME` when present so a caller can target a sandboxed/test
 * home, falling back to `os.homedir()` (which Bun resolves once at startup
 * and caches — `process.env.HOME` overrides don't affect it).
 */
function getShellConfigFile(shell: string, env: Record<string, string | undefined>): string {
	const home = env.HOME || os.homedir();
	if (shell.includes("zsh")) return path.join(home, ".zshrc");
	if (shell.includes("bash")) return path.join(home, ".bashrc");
	return path.join(home, ".profile");
}

/**
 * Generate the snapshot creation script.
 * This script sources the user's rc file and extracts functions, aliases, and options.
 * Matches Claude Code's snapshot generation logic.
 */
function generateSnapshotScript(shell: string, snapshotPath: string, rcFile: string): string {
	const hasRcFile = fs.existsSync(rcFile);
	const isZsh = shell.includes("zsh");
	const commonToolsRegex =
		"^(ls|dir|vdir|cat|head|tail|less|more|grep|egrep|fgrep|rg|find|fd|locate|sed|awk|perl|cp|mv|rm|mkdir|rmdir|touch|chmod|chown|ln|pwd|readlink|stat|cut|sort|uniq|xargs|tee|tr|basename|dirname)$";

	// Escape the snapshot path for shell
	const escapedPath = snapshotPath.replace(/'/g, "'\\''");

	// Function extraction differs between bash and zsh. Each form prints function
	// bodies on stdout so we can both persist them AND scan their bodies for
	// referenced env vars (issue #3470).
	const functionExtractor = isZsh
		? `# Force autoload all functions first
typeset -f > /dev/null 2>&1
# Get user function names - filter system/private ones
typeset +f 2>/dev/null | grep -vE '^(_|__)' | grep -vE '${commonToolsRegex}' | while read func; do
   typeset -f "$func" 2>/dev/null
done`
		: `# Force autoload all functions first
declare -f > /dev/null 2>&1
# Get user function names - filter system/private ones
declare -F 2>/dev/null | cut -d' ' -f3 | grep -vE '^(_|__)' | grep -vE '${commonToolsRegex}' | while read func; do
   declare -f "$func" 2>/dev/null
done`;

	// Shell options extraction
	const optionsScript = isZsh
		? `
echo "# Shell Options" >> "$SNAPSHOT_FILE"
setopt 2>/dev/null | sed 's/^/setopt /' | head -n 1000 >> "$SNAPSHOT_FILE"
`
		: `
echo "# Shell Options" >> "$SNAPSHOT_FILE"
shopt -p 2>/dev/null | head -n 1000 >> "$SNAPSHOT_FILE"
set -o 2>/dev/null | awk '$2 == "on" && $1 !~ /^(onecmd|monitor|restricted)$/ {print "set -o " $1}' | head -n 1000 >> "$SNAPSHOT_FILE"
echo "shopt -s expand_aliases" >> "$SNAPSHOT_FILE"
`;

	return `
SNAPSHOT_FILE='${escapedPath}'

# Snapshot may inline env-var values referenced by captured functions (#3470).
# Defence in depth: (a) JS caller pre-creates the file at 0600 so the shell's
# \`>|\`/\`>>\` redirections truncate/append without changing the inode mode,
# (b) we \`umask 077\` before AND after sourcing the rc so any other file the
# script creates is private even when the rc resets umask to 022, (c) JS
# caller chmods file + dir after the script exits.
umask 077

# Source user's rc file if it exists
${hasRcFile ? `source "${rcFile}" < /dev/null 2>/dev/null` : "# No user config file to source"}

# Re-tighten umask in case the rc reset it (common \`.bashrc\`/\`.zshrc\` set
# \`umask 022\` for the interactive shell).
umask 077

# Create/clear the snapshot file
echo "# Shell snapshot - generated by omp agent" >| "$SNAPSHOT_FILE"

# Unalias everything first to avoid conflicts when sourced
echo "unalias -a 2>/dev/null || true" >> "$SNAPSHOT_FILE"

# Capture function definitions into a variable so we can both persist them
# and scan their bodies for env-var references (issue #3470).
__omp_funcs=$(
${functionExtractor}
)
echo "# Functions" >> "$SNAPSHOT_FILE"
printf '%s\\n' "$__omp_funcs" >> "$SNAPSHOT_FILE"

# Re-export uppercase identifiers referenced by snapshotted functions whose
# value is set in the rc-sourced shell. Without this, activation idioms like
# mise's \`mise()\` -> \`command "$__MISE_EXE" "$@"\` blow up because the helper
# var is lost (issue #3470). Helper definitions are POSIX-shell so the same
# block works for both bash and zsh.
echo "# Captured function environment" >> "$SNAPSHOT_FILE"
${fnEnvHelper}
printf '%s\\n' "$__omp_funcs" | __omp_emit_referenced_exports >> "$SNAPSHOT_FILE"
unset -f __omp_sq_quote __omp_emit_export_for __omp_emit_referenced_exports 2>/dev/null
unset __omp_funcs __omp_qbuf __omp_qout __omp_sq __omp_xv __omp_name 2>/dev/null

${optionsScript}

# Export aliases (limit to 1000)
echo "# Aliases" >> "$SNAPSHOT_FILE"
# Filter out winpty aliases on Windows to avoid "stdin is not a tty" errors
if [[ "$OSTYPE" == "msys" ]] || [[ "$OSTYPE" == "cygwin" ]]; then
   alias 2>/dev/null | grep -v "='winpty " | grep -vE '^alias (${commonToolsRegex})=' | sed 's/^alias //g' | sed 's/^/alias -- /' | head -n 1000 >> "$SNAPSHOT_FILE"
else
   alias 2>/dev/null | grep -vE '^alias (${commonToolsRegex})=' | sed 's/^alias //g' | sed 's/^/alias -- /' | head -n 1000 >> "$SNAPSHOT_FILE"
fi

# Export PATH
echo "export PATH='$PATH'" >> "$SNAPSHOT_FILE"

# Verify snapshot was created
if [ ! -f "$SNAPSHOT_FILE" ]; then
   echo "Error: Snapshot file was not created" >&2
   exit 1
fi
`.trim();
}

/**
 * Create a shell snapshot, caching the result.
 * Returns the path to the snapshot file, or null if creation failed.
 *
 * `timeoutMs` is configurable so callers exercising failure handling do not
 * have to wait out the production startup budget.
 *
 * `env` is the shell-config overlay, not the whole child environment: the child
 * always starts from `process.env` with this overlay on top, because whatever
 * PATH the child sees is the PATH the snapshot bakes.
 */
/** Optional knobs for one snapshot creation. */
export interface SnapshotOptions {
	/** Creation budget; tests lower it so failure paths do not wait it out. */
	timeoutMs?: number
	/** Command sourced last (the bash init script), after the captured rc state. */
	initSourceLine?: string
	/** When false, skip capturing the user rc and write a minimal file instead. */
	captureUserRc?: boolean
	/**
	 * Extra lines appended after the init-script line: the command-resolution
	 * overrides (`enable -n` / forwarding functions) rendered by
	 * `command-config.ts`. They are part of the cache key, so changing a choice
	 * rebuilds the snapshot instead of reusing a stale one.
	 */
	extraLines?: readonly string[]
	/**
	 * Platform override. Production leaves it unset; the tests pin it so the
	 * POSIX branch can be exercised on a Windows box (same seam as
	 * `buildNonInteractiveEnv`'s `platform` argument).
	 */
	platform?: NodeJS.Platform
}

export async function getOrCreateSnapshot(
	shell: string,
	env: Record<string, string | undefined>,
	options: SnapshotOptions = {},
): Promise<string | null> {
	const { timeoutMs = SNAPSHOT_TIMEOUT_MS, initSourceLine, captureUserRc = true, extraLines = [] } = options
	const platform = options.platform ?? process.platform;
	const extraBlock = extraLines.length === 0 ? '' : `\n${extraLines.join('\n')}`;
	const cacheKey = initSourceLine || extraBlock ? `${shell}|${initSourceLine ?? ''}|${extraBlock}` : shell;
	// Return cached snapshot if valid
	const cached = cachedSnapshotPaths.get(cacheKey);
	if (cached && fs.existsSync(cached)) {
		return cached;
	}
	if (cached) {
		cachedSnapshotPaths.delete(cacheKey);
	}

	// Windows: no .bashrc in standard location, so there is no user env to
	// capture — but still create a minimal snapshot file so plugin injections
	// (rmSafe's rm → trash redefinition) have a source point on Windows Git
	// bash. The file holds only a comment header; executeBash appends the
	// injection when rmSafe is enabled.
	if (platform === "win32" || !captureUserRc) {
		const uid = process.getuid?.();
		const snapshotDir = path.join(
			os.tmpdir(),
			uid === undefined ? "omp-shell-snapshots" : `omp-shell-snapshots-${uid}`,
		);
		const snapshotPath = path.join(snapshotDir, `snapshot-bash-${crypto.randomUUID()}.sh`);
		try {
			fs.mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });
			fs.writeFileSync(
				snapshotPath,
				"# Shell snapshot - generated by omp agent (minimal)\n"
					+ (initSourceLine ? `${initSourceLine}\n` : "")
					+ (extraLines.length === 0 ? "" : `${extraLines.join("\n")}\n`),
				{ mode: 0o600 },
			);
			cachedSnapshotPaths.set(cacheKey, snapshotPath);
			return snapshotPath;
		} catch (err) {
			runtimeLogger().debug("shell-snapshot: windows snapshot dir unusable", {
				dir: snapshotDir,
				err: String(err),
			});
			return null;
		}
	}

	// The child shell starts from the host environment, not from the shell
	// config overlay alone. This function bakes the child's `$PATH` into the
	// snapshot (the script's `export PATH='$PATH'`), and that file is sourced
	// LAST when a session shell is created — so a child that starts without
	// PATH inherits bash's compiled-in default and overwrites the PATH brush
	// already copied from `process.env`. That is how POSIX lost every directory
	// an image adds through ENV (`/usr/local/cargo/bin`, `/usr/local/go/bin`, a
	// JDK or conda bin dir): `cargo`/`go`/`python3`/`javac` answered
	// `command not found` while the same container worked in a real shell. The
	// overlay keeps the last word (a configured env still beats the host value)
	// and `sanitizeSnapshotEnv` keeps BASH_ENV/ENV out of the child.
	const childEnv = sanitizeSnapshotEnv({ ...process.env, ...env });

	const rcFile = getShellConfigFile(shell, childEnv);

	// Snapshot dir is per-uid. `os.tmpdir()` is shared between accounts on Linux and
	// this dir is 0700 because the script may inline env-var values referenced by
	// captured functions (#3470), so a single shared name hands the first account an
	// exclusive dir and every other account's pre-create write below fails with
	// EACCES — which used to escape into `executeBash` and break every bash call.
	const uid = process.getuid?.();
	const snapshotDir = path.join(os.tmpdir(), uid === undefined ? "omp-shell-snapshots" : `omp-shell-snapshots-${uid}`);

	// Generate unique snapshot path
	const shellName = shell.includes("zsh") ? "zsh" : shell.includes("bash") ? "bash" : "sh";
	const snapshotPath = path.join(snapshotDir, `snapshot-${shellName}-${crypto.randomUUID()}.sh`);

	try {
		fs.mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });
		// `mode` only applies to a fresh mkdir; an existing dir keeps its mode, so
		// chmod it defensively. Ignore EPERM (dir owned by another account).
		try {
			fs.chmodSync(snapshotDir, 0o700);
		} catch {
			// best-effort
		}
		// Pre-create the snapshot file at 0600 so the shell's `>|` (truncate) and
		// `>>` (append) redirections inside `generateSnapshotScript` operate on an
		// existing inode and preserve the private mode, regardless of the umask
		// state inside the spawned shell. Without this, a `.bashrc` that sets
		// `umask 022` (the typical interactive default) before the script's first
		// redirection would create the file world-readable; the JS-side post-spawn
		// chmod would tighten it, but only after the shell finished writing every
		// captured env value to disk.
		fs.writeFileSync(snapshotPath, "", { mode: 0o600 });
	} catch (err) {
		// Unusable snapshot dir (foreign owner, read-only or full /tmp): run without
		// a snapshot instead of failing the caller's command.
		runtimeLogger().debug("shell-snapshot: snapshot dir unusable", { dir: snapshotDir, err: String(err) });
		return null;
	}

	// Generate and execute snapshot script
	const script = generateSnapshotScript(shell, snapshotPath, rcFile);

	let succeeded = false;
	try {
		const spawnEnv: Record<string, string> = {};
		for (const [key, value] of Object.entries(childEnv)) {
			if (value !== undefined) {
				spawnEnv[key] = value;
			}
		}
		const child = spawn(shell, ["-c", script], {
			env: spawnEnv,
			timeout: timeoutMs,
			stdio: "ignore",
			killSignal: "SIGKILL",
			// On Windows a console child of a console-less host (the desktop app)
			// gets a fresh console window; every other spawn in this stack opts
			// out of that (brush sets CREATE_NO_WINDOW, pi-utils passes
			// `windowsHide: true`). The snapshot shell never needs a console.
			windowsHide: true,
		});

		await new Promise<void>((resolve, reject) => {
			child.on("close", (code) => {
				if (code === 0) resolve();
				else reject(new Error(`exit ${code}`));
			});
			child.on("error", reject);
		});
		if (fs.existsSync(snapshotPath)) {
			// Defence-in-depth: the script's `umask 077` already locks the file at
			// first write, but chmod again in case the umask didn't take (exotic
			// shells) or a postmortem-restored file ended up looser.
			try {
				fs.chmodSync(snapshotPath, 0o600);
			} catch {
				// best-effort
			}
			scrubSnapshotInPlace(snapshotPath);
			// The init script is sourced last so it can override PATH/aliases captured
			// from the user's rc (issue #5: a Windows WSL stub earlier on PATH).
			if (initSourceLine) {
				try {
					fs.appendFileSync(snapshotPath, `\n${initSourceLine}\n`);
				} catch {
					// Best-effort: losing the init line must not fail the command.
				}
			}
			// Command overrides go last: they must be able to `enable -n` a builtin
			// the init script (or rc) may have touched, and a forwarding function
			// must be defined after any rc function of the same name.
			if (extraLines.length > 0) {
				try {
					fs.appendFileSync(snapshotPath, `\n${extraLines.join("\n")}\n`);
				} catch {
					// Best-effort: an override that cannot be written leaves defaults.
				}
			}
			cachedSnapshotPaths.set(cacheKey, snapshotPath);
			succeeded = true;
			return snapshotPath;
		}
	} catch {
		// Snapshot creation failed, proceed without it
	} finally {
		if (!succeeded) {
			try {
				fs.rmSync(snapshotPath, { force: true });
			} catch {
				// best-effort cleanup; force: true ignores ENOENT
			}
		}
	}

	return null;
}

/**
 * Delete every cached snapshot file and clear the cache. Called from the
 * plugin's disposal path (the pi-gateway original ran this through its
 * postmortem registry).
 */
export function cleanupSnapshots(): void {
	for (const snapshotPath of cachedSnapshotPaths.values()) {
		try {
			fs.unlinkSync(snapshotPath);
		} catch {
			// best-effort cleanup
		}
	}
	cachedSnapshotPaths.clear();
}
