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
import { sweepStaleTree } from "../shared/temp-sweep.ts";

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
/** Calls that come while a file is being made share it: another one would mean another session shell. */
const inflightSnapshots = new Map<string, Promise<string | null>>();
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
 * Not upstream's `omp-shell-snapshots`: {@link sweepStaleSnapshots} must not
 * reach the files of an Oh My Pi on the same machine.
 *
 * Per-uid: `os.tmpdir()` is shared between accounts on Linux and this dir is
 * 0700 because the script may inline env-var values referenced by captured
 * functions, so a single shared name would lock every other account out.
 */
function snapshotDir(): string {
	const uid = process.getuid?.();
	return path.join(os.tmpdir(), uid === undefined ? "dsh-tool-plus-snapshots" : `dsh-tool-plus-snapshots-${uid}`);
}

/** Keep a snapshot out of the sweep of another host starting now; false when it is gone. */
function markInUse(snapshotPath: string): boolean {
	const now = new Date();
	try {
		fs.utimesSync(snapshotPath, now, now);
		return true;
	} catch {
		return false;
	}
}

/** Remove the snapshots of hosts that did not get to {@link cleanupSnapshots}. */
export function sweepStaleSnapshots(): void {
	sweepStaleTree(snapshotDir());
}

export interface SnapshotOptions {
	/** Capture functions, aliases and options from the user's rc file (bash only). */
	captureUserRc: boolean
	/** Shell lines sourced after the captured state, in order. */
	additions: readonly string[]
	/** Budget for the rc file; tests lower it so a hanging one does not hold them up. */
	timeoutMs?: number
	/** Platform override, so the POSIX branch can be exercised on a Windows box. */
	platform?: NodeJS.Platform
}

/**
 * The file a new shell sources: the user's own rc state followed by what this
 * plugin adds. Everything that shapes the file is part of its cache key, so a
 * changed setting yields a new file rather than a stale one.
 *
 * `env` is the shell-config overlay, not the whole child environment.
 * @returns the file's path, or null when it cannot be written.
 */
export async function getOrCreateSnapshot(
	shell: string,
	env: Record<string, string | undefined>,
	{ captureUserRc, additions, timeoutMs = SNAPSHOT_TIMEOUT_MS, platform = process.platform }: SnapshotOptions,
): Promise<string | null> {
	// Windows has no rc file in the standard location.
	const capture = captureUserRc && platform !== "win32";
	const cacheKey = JSON.stringify([shell, capture, additions]);
	const cached = cachedSnapshotPaths.get(cacheKey);
	if (cached && markInUse(cached)) return cached;
	const inflight = inflightSnapshots.get(cacheKey);
	if (inflight) return inflight;

	const creation = createSnapshot(shell, env, { capture, additions, timeoutMs }).then((snapshotPath) => {
		inflightSnapshots.delete(cacheKey);
		if (snapshotPath !== null) cachedSnapshotPaths.set(cacheKey, snapshotPath);
		return snapshotPath;
	});
	inflightSnapshots.set(cacheKey, creation);
	return creation;
}

/** Write a new snapshot file; null when that is not possible. */
async function createSnapshot(
	shell: string,
	env: Record<string, string | undefined>,
	{ capture, additions, timeoutMs }: { capture: boolean; additions: readonly string[]; timeoutMs: number },
): Promise<string | null> {
	const dir = snapshotDir();
	const snapshotPath = path.join(dir, `snapshot-${crypto.randomUUID()}.sh`);
	try {
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		// `mode` only applies to a fresh mkdir; EPERM (foreign owner) surfaces on the write below.
		try {
			fs.chmodSync(dir, 0o700);
		} catch {
			// best-effort
		}
		// Created here at 0600 so the capture script's redirections keep the private
		// mode whatever umask the user's rc sets.
		const header = "# Shell snapshot - generated by omp agent\n";
		fs.writeFileSync(snapshotPath, header, { mode: 0o600 });
		if (capture && !(await captureUserShell(shell, env, snapshotPath, timeoutMs))) {
			// A failed capture may leave half a file behind: go on without the user's rc.
			fs.writeFileSync(snapshotPath, header);
		}
		if (additions.length > 0) fs.appendFileSync(snapshotPath, `\n${additions.join("\n")}\n`);
	} catch (err) {
		runtimeLogger().warn("shell-snapshot: cannot write the snapshot", { dir, err: String(err) });
		return null;
	}
	return snapshotPath;
}

/** Let the user's shell write its rc state into `snapshotPath`. */
async function captureUserShell(
	shell: string,
	env: Record<string, string | undefined>,
	snapshotPath: string,
	timeoutMs: number,
): Promise<boolean> {
	// The child starts from the host environment, not from the overlay alone: the
	// script bakes the child's `$PATH` into the snapshot, and that file is sourced
	// LAST when a session shell is created. A child without PATH would bake bash's
	// compiled-in default over the PATH brush already copied from `process.env`,
	// which is how every directory an image adds through ENV used to vanish.
	const childEnv = sanitizeSnapshotEnv({ ...process.env, ...env });
	const script = generateSnapshotScript(shell, snapshotPath, getShellConfigFile(shell, childEnv));
	try {
		const child = spawn(shell, ["-c", script], {
			env: childEnv,
			timeout: timeoutMs,
			stdio: "ignore",
			killSignal: "SIGKILL",
			// A console child of a console-less host (the desktop app) would open a window.
			windowsHide: true,
		});
		await new Promise<void>((resolve, reject) => {
			child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}`))));
			child.on("error", reject);
		});
	} catch (err) {
		runtimeLogger().warn("shell-snapshot: could not capture the user's rc", { shell, err: String(err) });
		return false;
	}
	scrubSnapshotInPlace(snapshotPath);
	return true;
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
