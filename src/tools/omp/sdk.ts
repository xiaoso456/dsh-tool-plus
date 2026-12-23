/**
 * DSH adapter for OMP `sdk.ts` — the `ToolSession` interface consumed by the
 * tool-plus engines (read/write/grep/glob/edit).
 *
 * Shared superset: read/write/grep/glob adapter copies declared the members
 * their engine touches; this shared copy keeps the union (read's
 * conflict-history, grep/glob's `getSessionSpawns`, the native edit store).
 * DSH provides a session adapter implementing this interface.
 */
import type { Settings } from './config/settings.ts'
import type { ToolConversationState } from './tools/tool-state.ts'

/**
 * Minimal ToolSession surface used by the OMP engines (verbatim member
 * shapes, shared superset). DSH provides a session adapter implementing
 * this interface.
 */
export interface ToolSession {
  /** Current working directory */
  cwd: string
  /** Whether an edit-capable tool is available (controls hashline output) */
  hasEditTool?: boolean
  /** Session settings (read.* keys; DSH maps them onto tool-plus config). */
  settings: Settings
  /**
   * DSH image bridge (拍板#22): attachment store + route vision-capability
   * probe handed to the read/fetch image paths. Optional — engines degrade to
   * a model-facing metadata text when absent.
   */
  imageBridge?: () => import('../shared/image-bridge.ts').ImageBridge | undefined
  /** Conversation-scoped tool state, shared by reference across calls (`tools/bridge/session.ts`). */
  state?: ToolConversationState
  getArtifactsDir?: () => string | null
}
