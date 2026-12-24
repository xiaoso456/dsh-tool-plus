/**
 * 引擎对"改动用户文件"的全部需求（端口）。
 *
 * 上游引擎各自直接落盘（LSP writethrough、`fs.rm`、归档 tmp+rename、`bun:sqlite`、
 * Rust `astEdit`）。DSH 里落盘归宿主，所以引擎只依赖这个接口；实现在
 * `tools/bridge/file-mutations.ts`。引擎自己的缓存、临时文件不算用户文件，不走这里。
 */
export interface FileMutations {
	/**
	 * 占住 `paths`，再运行 `run`；同一文件的下一次改动等它结束，不同文件互不影响。
	 * 目录连同它下面的所有文件一起占住。
	 *
	 * 改动几乎都是"读整个文件、算出新内容、写整个文件"，所以读取也必须在 `run` 里：
	 * 只占住写入，两次同时进行的改动仍会互相覆盖。写入方法只在 `run` 里拿得到，
	 * 漏掉这一步的代码编译不过。`run` 里不要再 `hold` 同一个文件，会等到自己。
	 *
	 * `signal` 中止时不再等待，也不再重试写入。
	 */
	hold<T>(paths: readonly string[], run: (files: HeldFiles) => Promise<T>, signal?: AbortSignal): Promise<T>;
}

/** 占住文件期间能做的改动；只用在传给 `hold` 的那些文件上。 */
export interface HeldFiles {
	/** 建或整文件替换 UTF-8 文本；父目录不存在时由后端创建。 */
	writeText(path: string, content: string): Promise<void>;
	/** 建或整文件原子替换任意字节（归档重写）。 */
	writeBytes(path: string, data: Uint8Array): Promise<void>;
	/** 删除一个文件；符号链接只删链接本身。 */
	remove(path: string): Promise<void>;
	/**
	 * 文件由引擎在原地改写（SQLite 行写入、Rust `astEdit`），字节不经过本端口，
	 * 动手前必须先过这一关；被策略拒绝时抛错。
	 */
	admitInPlace(path: string): Promise<void>;
}
