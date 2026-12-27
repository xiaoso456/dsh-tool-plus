/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * Bash command execution with streaming support and cancellation.
 *
 * Uses brush-core via native bindings for shell execution.
 */
import * as fs from "node:fs";
import { type MinimizerOptions, Shell, type ShellOptions, type ShellRunResult } from "@oh-my-pi/pi-natives";
import { runtimeLogger } from "../shared/logger.ts";
import { buildNonInteractiveEnv } from "./non-interactive-env.ts";
import { shellStartup, type ShellStartupOptions } from "./shell-startup.ts";
import { leftShellJobs, observeShellJobs, type ShellJob } from "./shell-jobs.ts";
import { quoteShellArg } from "./shell-quote.ts";
import { OutputSink } from "../omp/session/streaming-output.ts";
import { resolveWindowsShell } from "./windows-shell.ts";

// ── Shell configuration ─────────────────────────────────────────────────

export interface ShellConfig {
	shell: string;
	env: Record<string, string>;
}

/** The native output minimizer, when it is on. How much it takes is left to the engine, as upstream does. */
const MINIMIZER: MinimizerOptions = { enabled: true };

function isExecutable(path: string): boolean {
	try {
		fs.accessSync(path, fs.constants.X_OK);
		return true;
	} catch {
		return false;
	}
}


let cachedShellConfig: ShellConfig | null = null;

export function getShellConfig(): ShellConfig {
	if (cachedShellConfig) return cachedShellConfig;

	if (process.platform === "win32") {
		// Windows shell discovery via the procmgr port (windows-shell.ts):
		// Git install roots → scoop → bash.exe on PATH → sh.exe sibling → cmd.exe.
		cachedShellConfig = { shell: resolveWindowsShell(), env: {} };
		return cachedShellConfig;
	}

	// POSIX: use $SHELL or /bin/bash
	const envShell = process.env.SHELL;
	if (envShell && isExecutable(envShell)) {
		cachedShellConfig = { shell: envShell, env: { SHELL: envShell } };
		return cachedShellConfig;
	}
	cachedShellConfig = { shell: "/bin/bash", env: {} };
	return cachedShellConfig;
}

export interface BashExecutorOptions extends ShellStartupOptions {
	cwd?: string;
	/** Milliseconds before aborting the command; 0 disables the executor deadline. */
	timeout?: number;
	onChunk?: (chunk: string) => void;
	signal?: AbortSignal;
	/** Session key suffix to isolate shell sessions per agent */
	sessionKey?: string;
	/** Additional environment variables to inject */
	env?: Record<string, string>;
	/** Apply non-interactive env hardening to the command environment (default true). */
	nonInteractiveEnv?: boolean;
	/** Let the native minimizer rewrite the output of commands it knows (default false). */
	minimizerEnabled?: boolean;
	/** Wrap the command in `bash -c '…'` before execution (full bash environment). */
	useShellCommandWrapper?: boolean;
	/** OutputSink tail rolling budget (bytes). Falls back to DEFAULT_MAX_BYTES (50KB). */
	spillThreshold?: number;
	/** OutputSink head window (bytes). Falls back to 20KB. */
	headBytes?: number;
	/**
	 * Mirror the full raw output stream to this file while it streams — the
	 * upstream `artifactPath` seam (`session.allocateOutputArtifact("bash")`).
	 * The mirror triggers exactly when the inline head+tail windows overflow,
	 * so a spill file exists whenever output was dropped. Lossless by default
	 * (`ARTIFACT_DEFAULT_MAX_BYTES = 0`).
	 */
	artifactPath?: string;
	/**
	 * Called when the native minimizer rewrote the output, with the original
	 * pre-minimization text (upstream `onMinimizedSave`). Return the path the
	 * text was saved to; it is surfaced as {@link BashResult.originalOutputPath}
	 * so the model can recover what the minimizer discarded.
	 */
	onMinimizedSave?: (originalText: string) => string | undefined | Promise<string | undefined>;
	/** Track the `cmd &` children the command leaves running; see {@link BashResult.jobs}. */
	observeJobs?: boolean;
}

export interface BashResult {
	output: string;
	exitCode: number | undefined;
	cancelled: boolean;
	/** True when the command was killed by its timeout deadline (not a user abort). */
	timedOut?: boolean;
	truncated: boolean;
	totalLines: number;
	totalBytes: number;
	outputLines: number;
	outputBytes: number;
	/** Present when the native minimizer rewrote the output. */
	minimized?: { filter: string; inputBytes: number; outputBytes: number };
	/** Path of the spill file mirroring the full raw stream, when one was created. */
	spillPath?: string;
	/** Path holding the pre-minimization original text, when {@link onMinimizedSave} saved one. */
	originalOutputPath?: string;
	/** Lines/bytes elided between the retained head and tail windows (middle elision). */
	elidedLines?: number;
	elidedBytes?: number;
	workingDir?: string;
	/** True when the rmSafe injection failed: `rm` stays the system command and deletes permanently. */
	rmSafeInjectionFailed?: boolean;
	/** Children still running at the end, with {@link BashExecutorOptions.observeJobs}. */
	jobs?: ShellJob[];
	/**
	 * Set when the command overlapped another one on the session's persistent
	 * shell and so ran in a fork of it, which saw the shell's state as of before
	 * that command.
	 */
	fork?: ShellForkOutcome;
}

/** How a command that ran in a fork of the busy persistent shell ({@link BashResult.fork}) left the session. */
export interface ShellForkOutcome {
	/**
	 * What it set (variables, functions, aliases, options, traps) carried back into
	 * the session's shell, a name both set keeping the value of the command that
	 * ended last; `false`: it stayed in the fork.
	 */
	carried: boolean;
	/** It left background jobs running in the fork, where later commands' `jobs`, `wait` and `%N` miss them. */
	jobs: boolean;
}

/** The persistent Shell of one session key. */
interface ShellSession {
	shell: Shell;
	/** Set while the shell sources its startup lines; settles when it is done, however that went. */
	starting: Promise<void> | undefined;
	/** A command is in flight on it. */
	busy: boolean;
}

const shellSessions = new Map<string, ShellSession>();

/**
 * Release every persistent shell owned by `sessionId` (foreground shells and
 * retained `:async:` shells). Dropping the last reference SIGKILLs the native
 * shell and its children via kill-on-drop; called on session shutdown/unbind.
 */
export function closeSessionShells(sessionId: string): void {
	let released = 0;
	for (const key of shellSessions.keys()) {
		if (key.startsWith(sessionId)) {
			shellSessions.delete(key);
			released++;
		}
	}
	if (released > 0) runtimeLogger().info("bash-runtime released session shells", { sessionId, count: released });
}

/**
 * Shells retained past their turn because a background (`nohup`/`&`) job is
 * still running. A per-call `:async:` Shell is normally dropped at teardown,
 * which SIGKILLs its children via kill-on-drop. Keeping the reference alive lets
 * the process survive across turns; the Shell is dropped once its last
 * background job exits (reaped by the poll loop below). Children stay
 * kill-on-drop, so they still die when the harness tears the Shell down on exit.
 */
const retainedShells = new Set<Shell>();
const RETAIN_REAP_INTERVAL_MS = 5_000;

// Native cancellation may spend two seconds unwinding the shell before its
// N-API chunk bridge drains. The JS watchdog must not race that teardown.
const NATIVE_TIMEOUT_FALLBACK_GRACE_MS = 5_000;

// Upper bound on how long a cancelled run that returned before its native run
// settled keeps the persistent session busy. Native cancellation normally
// settles it in ~2s, but a wedged native run (e.g. a grandchild holding the
// stdout pipe) could otherwise hold the session key for the life of the
// process; past this bound the session is dropped.
const CANCELLED_RUN_SETTLE_TIMEOUT_MS = 30_000;

/** Keeps `shell` alive while it has live background jobs; whether it had any. */
async function retainShellWithLiveBackgroundJobs(shell: Shell): Promise<boolean> {
	let live: number;
	try {
		live = await shell.liveBackgroundJobCount();
	} catch {
		return false;
	}
	if (live <= 0) return false;
	retainedShells.add(shell);
	const interval = setInterval(() => {
		void shell
			.liveBackgroundJobCount()
			.then((remaining) => {
				if (remaining > 0) return;
				clearInterval(interval);
				retainedShells.delete(shell);
			})
			.catch(() => {
				clearInterval(interval);
				retainedShells.delete(shell);
			});
	}, RETAIN_REAP_INTERVAL_MS);
	interval.unref?.();
	return true;
}

/** A persistent Shell whose command ended. */
interface ShellRelease {
	sessionKey: string;
	session: ShellSession;
	/** It serves a single `:async:` run and is dropped after it. */
	oneShot: boolean;
}

/**
 * Ends a command's turn on the persistent shell cached under `sessionKey`.
 * The session stays cached, background jobs included, unless `reset` (its state
 * is unknown: the run failed or never settled), the session was closed
 * meanwhile, or it belongs to a single `:async:` run.
 */
async function releasePersistentShell(
	{ sessionKey, session, oneShot }: ShellRelease,
	{ reset }: { reset: boolean },
): Promise<void> {
	session.busy = false;
	const closed = shellSessions.get(sessionKey) !== session;
	if (!reset && !closed && !oneShot) return;
	if (!closed) shellSessions.delete(sessionKey);
	// Dropping the only reference to a Shell SIGKILLs any `nohup`/`&` children
	// (kill-on-drop). If the command left a live background job, retain the
	// Shell so the process survives; it is reaped once its last job exits.
	if (!reset) await retainShellWithLiveBackgroundJobs(session.shell);
}

/**
 * {@link releasePersistentShell} for a cancelled command that returned before its
 * native run settled (an abort, or the JS watchdog): the session stays in use, so
 * overlapping commands run on forks of it, until the run settles and the session
 * carries on as after Ctrl+C. A run still pending at the deadline is wedged; its
 * session is dropped.
 */
function releaseOnceSettled(release: ShellRelease, settled: Promise<unknown>): void {
	const { promise: deadline, resolve } = Promise.withResolvers<false>();
	const timer = setTimeout(resolve, CANCELLED_RUN_SETTLE_TIMEOUT_MS, false);
	timer.unref?.();
	void Promise.race([settled.then(() => true), deadline]).then((usable) => {
		clearTimeout(timer);
		return releasePersistentShell(release, { reset: !usable });
	});
}

/** Everything a shell needs before a run: options, command form, and identity. */
interface PreparedBashExecution {
	command: string;
	cwd: string | undefined;
	commandEnv: Record<string, string>;
	injectionFailedMarker: Pick<BashResult, "rmSafeInjectionFailed">;
	shellOptions: ShellOptions;
	sessionKey: string;
}

/**
 * Resolve the shell-side setup shared by {@link executeBash} and
 * {@link createStartedShell}, so that the latter sees what a session does.
 */
async function prepareBashExecution(
	command: string,
	options?: BashExecutorOptions,
): Promise<PreparedBashExecution> {
	// Automatically wrap in bash -c for full bash environment
	if (options?.useShellCommandWrapper === true) {
		command = `bash -c ${quoteShellArg(command)}`;
	}

	const { shell, env: shellEnv } = getShellConfig();
	const startup = await shellStartup(shell, shellEnv, options);
	// Carried on every result path so the renderer can surface the warning.
	const injectionFailedMarker: Pick<BashResult, "rmSafeInjectionFailed"> = startup.rmSafeInjectionFailed
		? { rmSafeInjectionFailed: true }
		: {};

	const minimizer = options?.minimizerEnabled === true ? MINIMIZER : undefined;

	const commandEnv = options?.nonInteractiveEnv === false ? (options?.env ?? {}) : buildNonInteractiveEnv(options?.env);

	const shellOptions: ShellOptions = {
		sessionEnv: startup.env,
		snapshotPath: startup.snapshotPath ?? undefined,
		minimizer,
	};
	const sessionKey = buildSessionKey(shell, startup.snapshotPath, shellEnv, options?.sessionKey, minimizer);

	return {
		command,
		// Kept as written: brush sets PWD from it, and realpathing would collapse symlinks.
		cwd: options?.cwd,
		commandEnv,
		injectionFailedMarker,
		shellOptions,
		sessionKey,
	};
}

/** Bounds the startup lines (the user's rc and init script); a command that needs the shell runs them again. */
const SHELL_START_TIMEOUT_MS = 30_000;

/** Runs the startup lines of `shell` and nothing else; whether that worked. */
async function startShell(shell: Shell, { cwd, commandEnv }: PreparedBashExecution): Promise<boolean> {
	try {
		const result = await shell.run({ command: ":", cwd, env: commandEnv, timeoutMs: SHELL_START_TIMEOUT_MS });
		return !result.cancelled && !result.timedOut && result.exitCode === 0;
	} catch (error) {
		runtimeLogger().debug("shell start failed", error);
		return false;
	}
}

/**
 * A shell of its own, started, that has not run a command yet.
 * @param options - the same shell-affecting options a real run would use.
 * @returns the shell, or null when it could not be started.
 */
export async function createStartedShell(options?: BashExecutorOptions): Promise<Shell | null> {
	const prepared = await prepareBashExecution(":", options);
	const shell = new Shell(prepared.shellOptions);
	if (await startShell(shell, prepared)) return shell;
	void shell.abort().catch(() => undefined);
	return null;
}

/**
 * The session cached under the key, or a new one that is starting. A fork of a
 * shell that has not started yet is unrelated to it, and what a command sets
 * there is lost; so the start is a step of its own, which every command waits
 * for and none can stop. One that fails leaves the shell as good as new: the
 * commands then run the startup lines themselves.
 */
function openShellSession(prepared: PreparedBashExecution): ShellSession {
	const existing = shellSessions.get(prepared.sessionKey);
	if (existing) return existing;
	const shell = new Shell(prepared.shellOptions);
	const session: ShellSession = { shell, busy: false, starting: undefined };
	session.starting = startShell(shell, prepared).then(() => {
		session.starting = undefined;
	});
	shellSessions.set(prepared.sessionKey, session);
	return session;
}

/** Waits for `started` within the command's own limits; what ended the wait otherwise. */
async function waitForStart(
	started: Promise<void>,
	{ signal, timeoutMs }: { signal: AbortSignal | undefined; timeoutMs: number },
): Promise<"timeout" | "abort" | undefined> {
	const { promise: interrupted, resolve } = Promise.withResolvers<"timeout" | "abort">();
	const timer = timeoutMs > 0 ? setTimeout(resolve, timeoutMs, "timeout") : undefined;
	const onAbort = () => resolve("abort");
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		return await Promise.race([started.then(() => undefined), interrupted]);
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}

export async function executeBash(command: string, options?: BashExecutorOptions): Promise<BashResult> {
	const prepared = await prepareBashExecution(command, options);
	const { commandEnv, injectionFailedMarker, sessionKey } = prepared;

	// Create output sink for truncation and artifact handling
	const sink = new OutputSink({
		onChunk: options?.onChunk,
		spillThreshold: options?.spillThreshold,
		headBytes: options?.headBytes ?? 20 * 1024,
		maxColumns: 768,
		chunkThrottleMs: options?.onChunk ? 50 : 0,
		artifactPath: options?.artifactPath,
	});

	// Finalize the sink into BashResult fields: the summary's `artifactPath`
	// (path of the spill file mirroring the raw stream, when one was created)
	// is surfaced as `spillPath`.
	const settle = async (notice?: string) => {
		const summary = await sink.dump(notice);
		const { artifactPath, ...rest } = summary;
		return { ...rest, spillPath: artifactPath };
	};

	// sink.push() is synchronous — buffer management, counters, and onChunk
	// all run inline. File writes (artifact path) are handled asynchronously
	// inside the sink. No promise chain needed.
	let acceptingChunks = true;
	const enqueueChunk = (chunk: string) => {
		if (acceptingChunks) sink.push(chunk);
	};

	if (options?.signal?.aborted) {
		return {
			exitCode: undefined,
			cancelled: true,
			...injectionFailedMarker,
			...(await settle("Command cancelled")),
		};
	}

	const session = openShellSession(prepared);
	let requestedTimeoutMs = options?.timeout;
	if (session.starting !== undefined) {
		const waitedSince = performance.now();
		const interruption = await waitForStart(session.starting, {
			signal: options?.signal,
			timeoutMs: requestedTimeoutMs ?? 0,
		});
		if (interruption !== undefined) {
			return {
				exitCode: undefined,
				cancelled: true,
				...injectionFailedMarker,
				...(interruption === "timeout" ? { timedOut: true } : {}),
				...(await settle(interruption === "timeout" ? undefined : "Command cancelled")),
			};
		}
		if (requestedTimeoutMs !== undefined && requestedTimeoutMs > 0) {
			requestedTimeoutMs = Math.max(1, Math.ceil(requestedTimeoutMs - (performance.now() - waitedSince)));
		}
	}

	// A persistent Shell runs one command at a time (the native session is a
	// mutex-guarded queue and `abort()` kills every in-flight run on it). When
	// calls overlap on the same key, the first one owns the persistent session;
	// the rest run in one-shot forks of it, which start from the session's state
	// before the owner's command and carry what they set back into it once they
	// end. A cancelled command keeps owning the session until its native run settles.
	const forked = session.busy;
	const executionShell = forked ? session.shell.fork() : session.shell;
	if (!forked) session.busy = true;
	// A fork's run settled: carry what it set into the session's shell, and keep
	// the fork alive while background jobs it started run (dropping it kills them).
	const settleFork = async (): Promise<{ fork?: ShellForkOutcome }> => {
		if (!forked) return {};
		const carried = session.shell.adopt(executionShell);
		return { fork: { carried, jobs: await retainShellWithLiveBackgroundJobs(executionShell) } };
	};
	const userSignal = options?.signal;
	const runAbortController = new AbortController();
	let abortCleanupPromise: Promise<void> | undefined;
	const abortShell = (): Promise<void> => {
		abortCleanupPromise ??= executionShell.abort().catch(() => undefined);
		return abortCleanupPromise;
	};
	const abortCurrentExecution = () => {
		if (!runAbortController.signal.aborted) {
			runAbortController.abort();
		}
		void abortShell();
	};
	const abortDeferred = Promise.withResolvers<"abort">();
	const abortHandler = () => {
		abortCurrentExecution();
		abortDeferred.resolve("abort");
	};
	if (userSignal) {
		userSignal.addEventListener("abort", abortHandler, { once: true });
	}

	let timeoutTimer: NodeJS.Timeout | undefined;
	const timeoutDeferred = Promise.withResolvers<"timeout">();
	const deadlineTimeoutMs = requestedTimeoutMs === 0 ? undefined : Math.max(1_000, requestedTimeoutMs ?? 300_000);
	const nativeTimeoutMs = requestedTimeoutMs !== undefined && requestedTimeoutMs > 0 ? requestedTimeoutMs : undefined;
	const nativeOwnsTimeout = nativeTimeoutMs !== undefined;
	if (deadlineTimeoutMs !== undefined) {
		const fallbackTimeoutMs = nativeOwnsTimeout
			? deadlineTimeoutMs + NATIVE_TIMEOUT_FALLBACK_GRACE_MS
			: deadlineTimeoutMs;
		timeoutTimer = setTimeout(() => {
			// Explicit timeouts are enforced inside pi-natives via `timeoutMs`.
			// Give native cancellation time to flush pipeline output and drain the
			// N-API bridge before this result-only watchdog gives up on the run.
			if (!nativeOwnsTimeout) {
				abortCurrentExecution();
			}
			timeoutDeferred.resolve("timeout");
		}, fallbackTimeoutMs);
	}

	let resetSession = false;
	// Set when the command returns before its native run settled.
	let unsettled: Promise<unknown> | undefined;
	// The shell lives on, so what a stopped command left in it has to be stopped by itself.
	const stopChildren = (result: ShellRunResult): void => {
		if (options?.observeJobs !== true) return;
		for (const child of leftShellJobs(executionShell, result.jobs ?? [])) {
			child.cancel();
			child.release();
		}
	};

	try {
		if (options?.observeJobs === true) observeShellJobs(executionShell);
		const runPromise = executionShell.run(
			{
				command: prepared.command,
				cwd: prepared.cwd,
				env: commandEnv,
				timeoutMs: nativeTimeoutMs,
				signal: runAbortController.signal,
				observeJobs: options?.observeJobs === true,
			},
			(err, chunk) => {
				if (!err) {
					enqueueChunk(chunk);
				}
			},
		);

		const winner = await Promise.race<
			{ kind: "result"; result: ShellRunResult } | { kind: "timeout" } | { kind: "abort" }
		>([
			runPromise.then((result) => ({ kind: "result" as const, result })),
			timeoutDeferred.promise.then((kind) => ({ kind })),
			abortDeferred.promise.then((kind) => ({ kind })),
		]);

		if (winner.kind === "timeout" || winner.kind === "abort") {
			acceptingChunks = false;
			const cleanupPromise = abortShell();
			const settled = Promise.allSettled([runPromise.then(stopChildren), cleanupPromise]);
			if (forked) void settled.then(settleFork);
			else unsettled = settled;
			return {
				exitCode: undefined,
				cancelled: true,
				...injectionFailedMarker,
				...(winner.kind === "timeout" ? { timedOut: true } : {}),
				...(await settle(winner.kind === "timeout" ? undefined : "Command cancelled")),
			};
		}
		if (timeoutTimer) {
			clearTimeout(timeoutTimer);
			timeoutTimer = undefined;
		}

		// Handle timeout
		if (winner.result.timedOut || winner.result.cancelled) stopChildren(winner.result);
		if (winner.result.timedOut) {
			return {
				exitCode: undefined,
				cancelled: true,
				timedOut: true,
				...injectionFailedMarker,
				...(await settleFork()),
				...(await settle()),
			};
		}

		// Handle cancellation
		if (winner.result.cancelled) {
			return {
				exitCode: undefined,
				cancelled: true,
				...injectionFailedMarker,
				...(await settleFork()),
				...(await settle("Command cancelled")),
			};
		}

		// When the native minimizer rewrote the output, save the original text
		// (upstream `onMinimizedSave`) and swap the sink's accumulated raw stream
		// for the minimized text so truncation applies to the minimized text and
		// the counters realign. The artifactPath mirror — if one was created
		// before the replacement — already holds the same raw stream; the
		// dedicated save covers rewrites that never overflowed the inline
		// windows.
		const minimized = winner.result.minimized;
		let originalOutputPath: string | undefined;
		if (minimized && minimized.text !== minimized.originalText) {
			if (options?.onMinimizedSave !== undefined) {
				try {
					originalOutputPath = await options.onMinimizedSave(minimized.originalText);
				} catch {
					originalOutputPath = undefined;
				}
			}
			sink.replace(minimized.text);
		}

		// Normal completion
		return {
			exitCode: winner.result.exitCode,
			cancelled: false,
			...injectionFailedMarker,
			minimized: minimized && minimized.text !== minimized.originalText
				? { filter: minimized.filter, inputBytes: minimized.inputBytes, outputBytes: minimized.outputBytes }
				: undefined,
			originalOutputPath,
			workingDir: winner.result.workingDir,
			...(options?.observeJobs === true ? { jobs: leftShellJobs(executionShell, winner.result.jobs ?? []) } : {}),
			...(await settleFork()),
			...(await settle()),
		};
	} catch (err) {
		resetSession = true;
		throw err;
	} finally {
		if (timeoutTimer) {
			clearTimeout(timeoutTimer);
		}
		if (userSignal) {
			userSignal.removeEventListener("abort", abortHandler);
		}
		if (!forked) {
			const release = { sessionKey, session, oneShot: options?.sessionKey?.includes(":async:") === true };
			if (unsettled !== undefined) releaseOnceSettled(release, unsettled);
			else await releasePersistentShell(release, { reset: resetSession });
		}
	}
}

function buildSessionKey(
	shell: string,
	snapshotPath: string | null,
	env: Record<string, string>,
	agentSessionKey?: string,
	minimizer?: MinimizerOptions,
): string {
	const entries = Object.entries(env);
	entries.sort(([a], [b]) => a.localeCompare(b));
	const envSerialized = entries.map(([key, value]) => `${key}=${value}`).join("\n");
	const minimizerSerialized = minimizer ? JSON.stringify(minimizer) : "";
	return [agentSessionKey ?? "", shell, snapshotPath ?? "", envSerialized, minimizerSerialized].join(
		"\n",
	);
}
