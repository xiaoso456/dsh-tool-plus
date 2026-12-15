/**
 * A-7/A-8 回归：edit adapter 补齐上游 dispatch 层（聚合 + 路径纠错）。
 *
 * 背景（second-impl-audit.md A-7/A-8）：上游 replace/patch/apply_patch 在
 * dispatch 层做两件 adapter 层缺失的事：
 *  1. executeSinglePathEntries / executeApplyPatchPerFile 聚合：保留引擎
 *     per-entry 文本、失败时输出 "Entries 1-N were already applied / NOT
 *     applied…re-issue only the failed and unapplied entries" 恢复指引
 *     （refs edit/index.ts:243-356）；
 *  2. resolveEditPath：mustExist + findUniqueWorkspaceSuffix 路径后缀纠错
 *     （refs edit/index.ts:92-107）。
 * 插件 adapter 自造了 "Edited X: N replacement(s)" 格式并用正则从人类文本
 * 回解计数；路径直传引擎，纠错能力丢失（verbatim findUniqueWorkspaceSuffix
 * 在库但 edit 链无人调用）。
 *
 * 修复方向：从 refs verbatim 移植 dispatch 聚合函数到 omp/edit/，adapter 导出
 * executeEditTool（镜像 read 的 executeReadTool 模式）并委托之。
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { executeEditTool } from '../../src/tools/edit/adapter/index.ts'

const tmpDirs: string[] = []
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-dispatch-'))
  tmpDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function execFor(cwd: string): any {
  return { agent: { session: { header: { cwd } } }, signal: undefined }
}

describe('原生 EditSession 原子性与多段/多文件编辑', () => {
  it('patch 多段编辑中途失败：原子回滚，文件保持原样', async () => {
    const dir = tmpDir()
    const file = path.join(dir, 'code.txt')
    fs.writeFileSync(file, 'alpha\nbeta\ngamma\n')

    const err = await executeEditTool(execFor(dir), {} as never, {
      path: file,
      edits: [
        { op: 'update', diff: '@@\n-alpha\n+ALPHA\n beta' },
        { op: 'update', diff: '@@\n-this-marker-does-not-exist\n+X' },
      ],
    }, null as never).then(
      () => null,
      (e: Error) => e,
    )

    expect(err).not.toBeNull()
    expect(fs.readFileSync(file, 'utf8')).toBe('alpha\nbeta\ngamma\n')
  })

  it('patch 多段编辑全成功：两处改动全部落盘', async () => {
    const dir = tmpDir()
    const file = path.join(dir, 'code.txt')
    fs.writeFileSync(file, 'alpha\nbeta\ngamma\n')

    const out = await executeEditTool(execFor(dir), {} as never, {
      path: file,
      edits: [
        { op: 'update', diff: '@@\n-alpha\n+ALPHA\n beta' },
        { op: 'update', diff: '@@\n beta\n-gamma\n+GAMMA' },
      ],
    }, null as never)

    expect(out.text).toContain('ALPHA')
    expect(out.text).toContain('GAMMA')
    expect(fs.readFileSync(file, 'utf8')).toBe('ALPHA\nbeta\nGAMMA\n')
  })

  it('sloppy 多文件编辑部分失败：已匹配文件落盘，未匹配文件保持原样并在输出中报告失败', async () => {
    const dir = tmpDir()
    const a = path.join(dir, 'a.txt')
    const b = path.join(dir, 'b.txt')
    fs.writeFileSync(a, 'alpha\n')
    fs.writeFileSync(b, 'beta\n')

    const out = await executeEditTool(execFor(dir), {} as never, {
      input: [
        '@@:open a.txt',
        '@@:find',
        'alpha',
        '@@:rep',
        'ALPHA',
        '@@:open b.txt',
        '@@:find',
        'does-not-exist',
        '@@:rep',
        'BETA',
      ].join('\n'),
    }, null as never)

    expect(fs.readFileSync(a, 'utf8')).toBe('ALPHA\n')
    expect(fs.readFileSync(b, 'utf8')).toBe('beta\n')
    expect(out.text).toContain('a.txt')
    expect(out.text).toContain('b.txt')
  })

  it('sloppy 单文件未匹配：抛出错误且文件保持原样', async () => {
    const dir = tmpDir()
    const b = path.join(dir, 'b.txt')
    fs.writeFileSync(b, 'beta\n')

    await expect(
      executeEditTool(execFor(dir), {} as never, {
        input: ['@@:open b.txt', '@@:find', 'does-not-exist', '@@:rep', 'BETA'].join('\n'),
      }, null as never),
    ).rejects.toThrow()
    expect(fs.readFileSync(b, 'utf8')).toBe('beta\n')
  })
})

describe('edit 路径纠错（A-8）', () => {
  it('路径缺前缀但工作区内唯一后缀匹配：原生 EditSession 自动恢复', async () => {
    const dir = tmpDir()
    fs.mkdirSync(path.join(dir, 'sub'))
    const file = path.join(dir, 'sub', 'hello.txt')
    fs.writeFileSync(file, 'hello\n')

    const out = await executeEditTool(execFor(dir), {} as never, {
      file_path: 'hello.txt',
      old_string: 'hello',
      new_string: 'HELLO',
    }, null as never)

    expect(out.text).toContain('sub/hello.txt')
    expect(out.text).toContain('HELLO')
    expect(fs.readFileSync(file, 'utf-8')).toBe('HELLO\n')
  })
})