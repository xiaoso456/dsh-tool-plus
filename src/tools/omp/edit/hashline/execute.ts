/**
 * Thin `hashline` entry point delegating to the unified native edit runner
 * (`executeNativeEdit`). Kept for direct hashline callers and wiring specs.
 */
import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import { MismatchError } from "../../../hashline/native/index.ts";
import type { ToolSession } from "../../../omp/tools/index.ts";
import type { WritethroughCallback } from "../../../omp/tools/writethrough.ts";
import type { EditToolDetails } from "../details";
import { executeNativeEdit } from "../native-execute.ts";
import { type HashlineParams, hashlineEditParamsSchema } from "./params";

export interface ExecuteHashlineSingleOptions {
	session: ToolSession;
	input: string;
	signal?: AbortSignal;
	writethrough: WritethroughCallback;
}

export async function executeHashlineSingle(
	options: ExecuteHashlineSingleOptions,
): Promise<AgentToolResult<EditToolDetails, typeof hashlineEditParamsSchema>> {
	return executeNativeEdit({
		session: options.session,
		mode: "hashline",
		args: { input: options.input } satisfies HashlineParams,
		signal: options.signal,
		writethrough: options.writethrough,
	}) as Promise<AgentToolResult<EditToolDetails, typeof hashlineEditParamsSchema>>;
}

export { MismatchError as HashlineMismatchError, type HashlineParams, hashlineEditParamsSchema };
