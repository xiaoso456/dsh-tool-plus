/**
 * Read-only status endpoints for the settings page: which browsers are
 * installed, whether the native packages work, whether rmSafe took effect.
 * @module @xiaoso/dsh-tool-plus/host/rpc/runtime-status
 */

import type { RuntimeConfig } from '../../config/settings.ts'
import {
  BROWSER_DETECT_ENDPOINT,
  NATIVE_STATUS_ENDPOINT,
  RM_SAFE_STATUS_ENDPOINT,
  type NativeComponentsValue,
} from '../../rpc/runtime-status.ts'
import { bundledCommandsStatus } from '../../tools/bash/dsh-cmds.ts'
import { rmSafeStatus } from '../../tools/bash/rm-safe-status.ts'
import { readNativeStatus } from '../../tools/shared/native-status.ts'
import { probeBrowsers } from '../browser-detect.ts'
import { hiddenConsoleStatus, installedConsoleVersion, type HiddenConsoleOutcome } from '../win32-console.ts'
import type { RpcEndpoints } from './endpoints.ts'

/** @param hostConsole - How setting up the hidden console went when the plugin started. */
export function runtimeStatusEndpoints(config: () => RuntimeConfig, hostConsole: HiddenConsoleOutcome): RpcEndpoints {
  return {
    [BROWSER_DETECT_ENDPOINT]: () => ({ found: probeBrowsers() }),
    [NATIVE_STATUS_ENDPOINT]: (): NativeComponentsValue => ({
      engine: readNativeStatus(),
      bundledCommands: bundledCommandsStatus(),
      hiddenConsole: hiddenConsoleStatus(hostConsole, installedConsoleVersion()),
    }),
    [RM_SAFE_STATUS_ENDPOINT]: () => rmSafeStatus(config()),
  }
}
