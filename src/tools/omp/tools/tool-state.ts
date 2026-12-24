import type { EditStore } from "@oh-my-pi/pi-natives";
import type { ConflictHistory } from "./conflict-detect.ts";
import type { PendingAction } from "./resolve.ts";

/**
 * State a conversation accumulates through its tools, each field created on first use by its accessor.
 *
 * Subset of upstream `tools/tool-state.ts` (v19.6.0): only the fields the DSH port touches. A
 * conversation owns exactly one instance and every per-call `ToolSession` holds it **by reference**
 * (`tools/bridge/session.ts`), so concurrent calls can never overwrite each other's state.
 */
export class ToolConversationState {
	/** Native snapshots, clipboard registers, and no-op guard shared by edit calls. */
	editStore?: EditStore;
	/** Unresolved merge conflict regions surfaced by `read`; `write conflict://N` splices entry N. */
	conflictHistory?: ConflictHistory;
	/** Last output per read path and how often it came back unchanged. */
	repeatReads?: Map<string, { hash: number; count: number }>;
	/** Staged previews waiting to be applied or discarded; the last one is handled first. */
	pendingActions?: PendingAction[];
}

/** Anything carrying a conversation state slot (the `ToolSession` facade, or a bare owner in tests). */
export interface ToolStateOwner {
	state?: ToolConversationState;
}

/** The session's conversation state, created on first use. */
export function getToolConversationState(session: ToolStateOwner): ToolConversationState {
	session.state ??= new ToolConversationState();
	return session.state;
}
