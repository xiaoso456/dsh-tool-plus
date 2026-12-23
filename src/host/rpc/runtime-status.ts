/**
 * Read-only status endpoints for the settings page: which browsers are
 * installed, which native addon runs, whether rmSafe took effect.
 * @module @xiaoso/dsh-tool-plus/host/rpc/runtime-status
 */

import type { RuntimeConfig } from '../../config/settings.ts'
import {
  BROWSER_DETECT_ENDPOINT,
  NATIVE_STATUS_ENDPOINT,
  RM_SAFE_STATUS_ENDPOINT,
  type NativeStatusValue,
} from '../../rpc/runtime-status.ts'
import { rmSafeStatus } from '../../tools/bash/rm-safe-status.ts'
import { readNativeStatus } from '../../tools/shared/native-status.ts'
import { probeBrowsers } from '../browser-detect.ts'
import type { RpcEndpoints } from './endpoints.ts'

export function runtimeStatusEndpoints(config: () => RuntimeConfig): RpcEndpoints {
  return {
    [BROWSER_DETECT_ENDPOINT]: () => ({ found: probeBrowsers() }),
    [NATIVE_STATUS_ENDPOINT]: (): NativeStatusValue => readNativeStatus(),
    [RM_SAFE_STATUS_ENDPOINT]: () => rmSafeStatus(config()),
  }
}
