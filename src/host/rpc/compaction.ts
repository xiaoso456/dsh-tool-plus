/**
 * Compaction endpoints of the settings page.
 * @module @xiaoso/dsh-tool-plus/host/rpc/compaction
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import { SUMMARY_MODELS_ENDPOINT, type ModelProviderValue, type SummaryModelsValue } from '../../rpc/compaction.ts'
import { runtimeLogger } from '../../tools/shared/logger.ts'
import type { RpcEndpoints } from './endpoints.ts'

export function compactionEndpoints(ctx: Context): RpcEndpoints {
  return {
    [SUMMARY_MODELS_ENDPOINT]: async (): Promise<SummaryModelsValue> => {
      const llm = ctx.get('llm')
      if (llm === undefined) return { providers: [] }
      const providers = await Promise.all(llm.listProviders().map(async ({ id, name }): Promise<ModelProviderValue> => {
        try {
          return { name, models: (await llm.listModels(id)).map(model => ({ value: `${id}/${model.id}`, name: model.name })) }
        } catch (error) {
          // One provider that cannot be asked must not hide the others.
          runtimeLogger().debug('model list', { provider: id, error: String(error) })
          return { name, models: [] }
        }
      }))
      return { providers: providers.filter(provider => provider.models.length > 0) }
    },
  }
}
