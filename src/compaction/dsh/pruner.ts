/**
 * The pruner row of our presets.
 *
 * The official engine lets it cut every long tool result just before a summary
 * is written. Our methods read the results themselves, and a summary written
 * ahead of time would no longer match, so with our compaction on it cuts nothing.
 * @module @xiaoso/dsh-tool-plus/tool-result-pruner
 */

import { ToolResultPruner, type PruneResult } from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import type { Session } from '@deepseek-ai/dsh-session'
import { activeCompaction } from './settings-service.ts'

export class ToolPlusResultPruner extends ToolResultPruner {
  override pruneSession(session: Session): PruneResult {
    return activeCompaction(this.ctx) === undefined ? super.pruneSession(session) : { pruned: [], charsRemoved: 0 }
  }
}

export default ToolPlusResultPruner
