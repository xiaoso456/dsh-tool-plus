/**
 * Wire contract of the compaction endpoints.
 * @module @xiaoso/dsh-tool-plus/rpc/compaction
 */

/** Endpoint that lists the models a summary can be written with. */
export const SUMMARY_MODELS_ENDPOINT = 'compaction/models'

/** One provider with the models it offers. */
export interface ModelProviderValue {
  name: string
  /** `value` is what the setting stores: `provider/model`. */
  models: readonly { value: string; name: string }[]
}

/** compaction/models result. */
export interface SummaryModelsValue {
  providers: readonly ModelProviderValue[]
}
