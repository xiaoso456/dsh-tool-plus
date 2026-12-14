/**
 * Filesystem scan cache invalidation hooks.
 *
 * `@oh-my-pi/pi-natives@19.6.0` removed the explicit `invalidateFsScanCache`
 * export; native scan caches now track filesystem updates directly. Keep the
 * call-site hooks as no-ops so callers remain uniform.
 */
export function invalidateFsScanAfterWrite(_path: string): void {}

/**
 * Invalidate shared filesystem scan caches after deleting a file.
 */
export function invalidateFsScanAfterDelete(_path: string): void {}

/**
 * Invalidate shared filesystem scan caches after a rename/move.
 */
export function invalidateFsScanAfterRename(_oldPath: string, _newPath: string): void {}
