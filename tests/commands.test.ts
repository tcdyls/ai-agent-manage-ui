import { afterEach, describe, expect, it, vi } from 'vitest'
import { allowedCommand, executions, readLog, templates } from '../src/commands'
import { handleEvent, store } from '../src/store'

const caps = { git: true, maven: true, mavenOnline: false, approvalRequired: true, maxFiles: 20, maxChangeBytes: 1048576 }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('项目命令与执行日志', () => {
  it('按项目能力提供命令模板，固定模板逐参数匹配', () => {
    expect(templates({ ...caps, git: false, maven: false })).toEqual(['java --version'])
    expect(templates(caps)).toContain('git status --short')
    expect(templates(caps)).toContain('mvn test')
    expect(allowedCommand(['git', 'status', '--short'])).toBe(true)
    expect(allowedCommand(['git', 'status --short'])).toBe(false)
    expect(allowedCommand(['git', 'diff', '--cached'])).toBe(true)
    expect(allowedCommand(['git', 'push'])).toBe(false)
  })

  it('Git 写入只接受显式文件或一条提交说明', () => {
    expect(allowedCommand(['git', 'add', '文档/新 文件.md'])).toBe(true)
    expect(allowedCommand(['git', 'restore', '--staged', 'readme.md'])).toBe(true)
    expect(allowedCommand(['git', 'commit', '-m', '完善 使用说明'])).toBe(true)
    for (const path of ['.', '../外部', 'D:/dir/a.txt', 'abc\\a', '*.md', 'a/.git/config', '--all']) {
      expect(allowedCommand(['git', 'add', path])).toBe(false)
    }
    expect(allowedCommand(['git', 'add', ...Array.from({ length: 21 }, (_, i) => i + '.txt')])).toBe(false)
    expect(allowedCommand(['git', 'commit', '--amend'])).toBe(false)
    expect(allowedCommand(['git', 'add', 'A.txt', 'a.txt'])).toBe(false)
    expect(allowedCommand(['git', 'restore', '--staged', 'a/../x'])).toBe(false)
  })

  it('Maven 只开放离线构建阶段和兼容的模块、测试参数', () => {
    for (const args of [
      ['mvn', '-pl', 'core,api/impl', '-am', 'clean', 'package', '-DskipTests'],
      ['mvn', 'test', '-Dtest=demo.OrderTest#save'], ['mvn', 'verify'], ['mvn', '-v'],
    ]) expect(allowedCommand(args)).toBe(true)
    for (const args of [
      ['mvn', 'package', '-am'], ['mvn', 'test', '-DskipTests', '-Dtest=A'],
      ['mvn', 'package', '-pl', '../other'], ['mvn', 'deploy'], ['mvn', 'validate', '-DskipTests'],
      ['mvn', 'test', '-s', 'settings.xml'], ['mvn', 'clean'], ['mvn', 'test', 'verify'],
    ]) expect(allowedCommand(args)).toBe(false)
  })

  it('执行列表按原助手、项目、任务过滤，日志使用后端的 UTF-8 字节游标', async () => {
    const mock = vi.fn().mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(Response.json({ text: '甲🌱', nextCursor: 7, hasMore: true }))
      .mockResolvedValueOnce(Response.json({ text: '乙', nextCursor: 10, hasMore: false }))
    vi.stubGlobal('fetch', mock)
    await executions('a', 'p', 't', 2)
    expect(mock.mock.calls[0][0]).toContain('/api/command-executions?projectId=p&page=2&pageSize=20&taskId=t')
    const first = await readLog('a', 'run', 0)
    const last = await readLog('a', 'run', first.nextCursor)
    expect(first.text + last.text).toBe('甲🌱乙')
    expect(mock.mock.calls[2][0]).toContain('/run/logs?cursor=7&limit=65536')
    for (const [, options] of mock.mock.calls) expect(options.headers['X-Agent-Id']).toBe('a')
  })

  it('游标倒退或不推进时停止补读', async () => {
    const mock = vi.fn().mockResolvedValueOnce(Response.json({ text: '', nextCursor: 3, hasMore: true }))
      .mockResolvedValueOnce(Response.json({ text: '', nextCursor: 0, hasMore: false }))
    vi.stubGlobal('fetch', mock)
    await expect(readLog('a', 'e', 3)).rejects.toThrow('游标')
    await expect(readLog('a', 'e', 3)).rejects.toThrow('游标')
  })

  it('输出事件不能代替已读位置，步骤及执行状态事件仅合并刷新', async () => {
    vi.useFakeTimers()
    const mock = vi.fn(async () => Response.json({ pending: 0 }))
    vi.stubGlobal('fetch', mock)
    const { operationRevision } = store
    handleEvent('command.output', '{"executionId":"x","cursor":10000}')
    expect(store.commandOutput.id).toBe('x')
    expect(store.commandOutput).not.toHaveProperty('cursor')
    expect(mock).not.toHaveBeenCalled()
    for (const name of ['task.step.started','command.started','command.completed','task.step.completed']) {
      handleEvent(name, '{"agentId":"a","taskId":"t","approvalId":"ap","executionId":"x"}')
    }
    await vi.advanceTimersByTimeAsync(180)
    expect(store.operationRevision).toBe(operationRevision + 1)
    expect(mock).toHaveBeenCalledTimes(1)
  })
})
