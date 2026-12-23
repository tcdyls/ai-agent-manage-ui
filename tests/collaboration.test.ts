import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connect, handleEvent, store } from '../src/store'
import { taskActions } from '../src/tasks'

describe('跨智能体任务来源', () => {
  it('重启后普通任务与交接任务可以恢复，失效的监控分析不得补发', () => {
    const task = { status: 'QUEUED', restartPaused: true, turnId: null } as const
    expect(taskActions(task, true).resume).toBe(true)
    expect(taskActions({ ...task, sourceType: 'HANDOFF' }, true).resume).toBe(true)
    expect(taskActions({ ...task, sourceType: 'MONITOR' }, true).resume).toBe(false)
  })
})

describe('跨模块事件恢复', () => {
  const received = vi.fn(async (url: string) => Response.json(url.endsWith('/agents') ? [] : { pending: 0, unread: 0 }))
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', received)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    received.mockClear()
  })
  it('一次采样引发多条变化时合并刷新，交接摘要不会创建正文流', async () => {
    const { monitorRevision, handoffRevision, revision } = store
    for (const type of ['monitor.rule.changed', 'monitor.state.changed', 'monitor.event.created', 'monitor.advice.updated']) {
      handleEvent(type, '{"agentId":"a","ruleId":"r"}')
    }
    for (const type of ['handoff.created', 'handoff.updated']) {
      handleEvent(type, '{"agentId":"b","taskId":"t","handoffId":"h","status":"COMPLETED"}')
    }
    await vi.advanceTimersByTimeAsync(160)
    expect(store.monitorRevision).toBe(monitorRevision + 1)
    expect(store.handoffRevision).toBe(handoffRevision + 1)
    expect(store.revision).toBe(revision + 1)
    expect(received).not.toHaveBeenCalled()
    expect(store.streams).toEqual({})
  })
  it('删除规则后独立重查未读数', async () => {
    handleEvent('monitor.rule.changed', '{"agentId":"a","ruleId":"r","deleted":true}')
    await vi.advanceTimersByTimeAsync(160)
    expect(received.mock.calls.map(([path]) => path)).toEqual([expect.stringMatching(/notifications\/statistics$/)])
  })
  it('同版本确认、进度保存和续接事件只触发补查，不视为任务快照', async () => {
    const { experienceRevision, checkpointRevision, continuationRevision, revision } = store
    for (const status of ['DRAFT', 'CONFIRMED']) {
      handleEvent('experience.changed', JSON.stringify({ agentId: 'a', taskId: 't', experienceId: 'e', version: 1, status }))
      await vi.advanceTimersByTimeAsync(160)
    }
    handleEvent('task.checkpoint.changed', '{"agentId":"b","taskId":"t","conversationId":"c","updatedAt":100}')
    handleEvent('continuation.created', '{"agentId":"b","taskId":"u","sourceTaskId":"t","continuationId":"r"}')
    await vi.advanceTimersByTimeAsync(160)
    expect(store.experienceRevision).toBe(experienceRevision + 2)
    expect(store.checkpointRevision).toBe(checkpointRevision + 1)
    expect(store.continuationRevision).toBe(continuationRevision + 1)
    expect(store.revision).toBe(revision + 1)
    expect(store.streams).toEqual({})
    expect(received).not.toHaveBeenCalled()
    handleEvent('task.completed', '{"id":"u","agentId":"b","sourceType":"USER","sourceId":"r","status":"COMPLETED"}')
    await vi.advanceTimersByTimeAsync(160)
    expect(store.continuationRevision).toBe(continuationRevision + 2)
  })
  it('单条连接注册全部具名事件，重连只读刷新，不重发分析和确认', async () => {
    const names = new Set<string>()
    let source: { onopen?: () => void, onerror?: () => void } = {}
    vi.stubGlobal('EventSource', class {
      onopen?: () => void
      onerror?: () => void
      constructor() { source = this }
      addEventListener(name: string) { names.add(name) }
      close() {}
    })
    const stop = connect()
    await vi.advanceTimersByTimeAsync(1)
    expect(names.size).toBe(33)
    for (const name of ['experience.changed', 'task.checkpoint.changed', 'continuation.created']) expect(names.has(name)).toBe(true)
    expect(names.has('handoff.updated')).toBe(true)
    expect(names.has('monitor.advice.updated')).toBe(true)
    const { monitorRevision, handoffRevision, experienceRevision, checkpointRevision, continuationRevision } = store
    source.onerror?.()
    source.onopen?.()
    await vi.advanceTimersByTimeAsync(1)
    expect(store.monitorRevision).toBe(monitorRevision + 1)
    expect(store.handoffRevision).toBe(handoffRevision + 1)
    expect(store.experienceRevision).toBe(experienceRevision + 1)
    expect(store.checkpointRevision).toBe(checkpointRevision + 1)
    expect(store.continuationRevision).toBe(continuationRevision + 1)
    expect(received).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'POST' }))
    stop()
  })
})
