/**
 * 引擎对"改动用户文件"的全部需求（端口）。
 *
 * 上游引擎各自直接落盘（LSP writethrough、`fs.rm`、归档 tmp+rename、`bun:sqlite`、
 * Rust `astEdit`）。DSH 里落盘归宿主，所以引擎只依赖这个接口；实现与后端选择在
 * `tools/bridge/file-mutations.ts`。引擎自己的缓存、临时文件不算用户文件，不走这里。
 */
export interface FileMutations {
	/** 建或整文件替换 UTF-8 文本；父目录不存在时由后端创建。 */
	writeText(path: string, content: string, signal?: AbortSignal): Promise<void>;
	/** 建或整文件原子替换任意字节（归档重写）。 */
	writeBytes(path: string, data: Uint8Array, signal?: AbortSignal): Promise<void>;
	/** 删除一个文件；符号链接只删链接本身。 */
	remove(path: string, signal?: AbortSignal): Promise<void>;
	/**
	 * 文件由引擎在原地改写（SQLite 行写入、Rust `astEdit`），字节不经过本端口，
	 * 动手前必须先过这一关；被策略拒绝时抛错。
	 */
	admitInPlace(path: string): Promise<void>;
}
