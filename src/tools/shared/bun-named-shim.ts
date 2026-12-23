/**
 * Stand-in for `import … from "bun"` in `pi-utils`, whose barrel is loaded whole
 * by the test runner. tsdown and vitest alias "bun" to this module; the `Bun`
 * global is installed separately by `bun-shim.ts`.
 */
import { parse, stringify } from 'yaml'

export const YAML = { parse: (text: string): unknown => parse(text), stringify: (value: unknown): string => stringify(value) }

/** Bun's build-plugin hook (`pi-utils` module timer); nothing to register on Node. */
export function plugin(): void {}

export type Subprocess = unknown
export type Spawn = unknown
