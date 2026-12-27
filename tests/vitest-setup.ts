/**
 * Vitest global setup: gives the plugin a home of its own, so that no spec reads
 * or writes the developer's, and installs the Bun compatibility shim before any OMP
 * tool module loads (pi-utils reads `Bun.env` at import time).
 */
import * as path from 'node:path'
import { installBunShim } from '../src/tools/shared/bun-shim.ts'

process.env.DSH_HOME = path.resolve('node_modules/.cache/tool-plus-spec-home')

installBunShim()
