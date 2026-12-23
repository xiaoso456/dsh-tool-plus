import { getToolConversationState, type ToolStateOwner } from "./tool-state.ts";

/** Identical results in a row before the model is told so. */
const HINT_THRESHOLD = 3;
/** Paths remembered per conversation; the record starts over beyond that. */
const TRACKED_PATHS = 64;

/**
 * A line for the model when the same read keeps returning the same text. Weak
 * models re-issue an unchanged read dozens of times; naming the repetition
 * breaks the loop. The count restarts whenever the output changes.
 */
export function repeatReadHint(session: ToolStateOwner, path: string, text: string): string | undefined {
	const state = getToolConversationState(session);
	const seen = (state.repeatReads ??= new Map());
	if (seen.size > TRACKED_PATHS) seen.clear();
	const hash = Bun.hash(text);
	const previous = seen.get(path);
	const count = previous?.hash === hash ? previous.count + 1 : 1;
	seen.set(path, { hash, count });
	if (count < HINT_THRESHOLD) return undefined;
	return `[You have received this identical output ${count} times. Re-reading '${path}' will not change it — use a narrower selector (path:A-B), or proceed.]`;
}
