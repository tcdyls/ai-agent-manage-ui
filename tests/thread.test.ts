import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, origin } from '../src/api'
import { history, runningTask, timeline } from '../src/thread'
import { appendDelta, markDisconnected, outputFor, readOutput, removeOutputs, trackTask } from '../src/streams'
import { handleEvent, select, store } from '../src/store'
import type { Agent, Conversation, Message, Task, TaskSummary } from '../src/types'

const scope = { agentId: 'writer', conversationId: 'foo' }
const thread = { agentId: scope.agentId, id: scope.conversationId }
const task = { ...scope, status: 'RUNNING', turnId: 'turn', id: 't' } as Task
const row = { ...scope, status: 'RUNNING', taskId: 't' } as TaskSummary
const delta = { ...scope, taskId: 't', delta: '雨' }
const response = (body: unknown) => new Response(JSON.stringify(body))
const fetchMock = vi.fn<typeof fetch>()
function message(id: string, role: Message['role'], content: string): Message {
  return { id, conversationId: 'foo', role, taskId: 't', content, createdAt: 0 }
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  removeOutputs(scope.agentId)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockReset()
})

describe('本机请求约束', () => {
  it('无正文的删除仅发送确认头，204 不读取 JSON', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    expect(await api('/api/agents/x', { method: 'DELETE', token: 'secret' })).toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith(origin + '/api/agents/x', expect.objectContaining({
      body: undefined, headers: { 'X-Deletion-Token': 'secret' },
    }))
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('secret')
  })
  it('任务请求带所属助手，冲突不重试', async () => {
    fetchMock.mockResolvedValue(new Response('{"message":"任务已结束","code":"NOT_RUNNING"}', { status: 409 }))
    await expect(api('/api/tasks/t/steer', { method: 'POST', body: { input: '继续' }, agentId: 'writer' }))
      .rejects.toMatchObject({ status: 409, code: 'NOT_RUNNING', message: '任务已结束' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ 'Content-Type': 'application/json', 'X-Agent-Id': 'writer' })
  })
  it('超时或网络错误不重发', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'))
    await expect(api('/api/tasks/t/resume', { method: 'POST', agentId: 'writer' })).rejects.toBeInstanceOf(ApiError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('会话历史与任务归属', () => {
  it('保留超过 JS 安全整数的消息 ID，按游标取下一页并覆盖重复记录', async () => {
    const cursor = '90071992547409931'
    const first = Array.from({ length: 100 }, (_, i) => message(i === 99 ? cursor : String(i + 1), 'USER', '初次'))
    fetchMock.mockResolvedValueOnce(response(first)).mockResolvedValueOnce(response([
      message(cursor, 'USER', '新内容'), message('90071992547409932', 'ASSISTANT', '结果'),
    ]))
    const result = await history(thread)
    expect(result).toHaveLength(101)
    expect(result[99].content).toBe('新内容')
    expect(fetchMock.mock.calls[1][0]).toContain('afterId=' + cursor)
  })
  it('最新提交仍在排队时控制较早的运行任务', async () => {
    fetchMock.mockResolvedValue(response(task))
    const active = await runningTask([{ ...row, taskId: 'newer', status: 'QUEUED' }, row])
    expect(active?.id).toBe('t')
    expect(fetchMock.mock.calls[0][0]).toBe(origin + '/api/tasks/t')
  })
  it('拒绝使用已经切换到其他助手的任务详情', async () => {
    fetchMock.mockResolvedValue(response({ ...task, agentId: 'other' }))
    expect(await runningTask([row])).toBeUndefined()
  })
  it('同名助手切换、删除后只清除被删除助手的草稿', () => {
    vi.useFakeTimers()
    try {
      store.agents = [{ id: 'writer', name: '同名' }, { id: 'other', name: '同名' }] as Agent[]
      const conversation = (agentId: string, id: string): Conversation => ({
        agentId, id, title: '同名会话', archived: false, createdAt: 0, updatedAt: 0, threadId: null,
        archivedAt: null, lastTaskId: null, lastTaskStatus: null,
      })
      store.conversations = { writer: [conversation('writer', 'foo'), conversation('writer', 'bar')], other: [conversation('other', 'x')] }
      store.drafts = { 'writer/foo': '草稿一', 'other/x': '草稿二' }
      select('writer', 'bar')
      select('other')
      select('writer')
      expect(store.conversationId).toBe('bar')
      handleEvent('agent.deleted', '{"agentId":"writer"}')
      expect(store.currentConversation?.id).toBe('x')
      expect(store.drafts).toEqual({ 'other/x': '草稿二' })
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
})

describe('增量与快照', () => {
  it('允许事件先到，跨会话增量不串流，多次追加保留独立消息', () => {
    appendDelta(delta)
    trackTask(task, true)
    appendDelta({ ...delta, agentId: 'other' })
    appendDelta({ ...delta, conversationId: 'bar' })
    appendDelta({ ...delta, delta: '停' })
    expect(outputFor({ ...scope, agentId: 'other' }, task.id)).toBeUndefined()
    const list = timeline(thread, [message('1', 'USER', '标题'), message('2', 'ASSISTANT', '雨'), message('3', 'USER', '补充')], [row])
    expect(list.map(m => m.content)).toEqual(['标题', '雨停', '补充'])
  })
  it('断流后拒绝重叠的增量，完整结果覆盖正文', async () => {
    appendDelta(delta)
    markDisconnected()
    appendDelta(delta)
    expect(outputFor(scope, 't')).toBe('雨')
    fetchMock.mockResolvedValue(response({ task, output: '雨停以后' }))
    await readOutput('t')
    appendDelta(delta)
    expect(outputFor(scope, 't')).toBe('雨停以后')
  })
  it('终态后不接受迟到的旧快照和增量', async () => {
    let done!: (r: Response) => void
    trackTask(task)
    fetchMock.mockReturnValueOnce(new Promise(resolve => { done = resolve }))
      .mockResolvedValueOnce(response({ task: { ...task, status: 'COMPLETED' }, output: '完整' }))
    const delayed = readOutput('t')
    await readOutput('t', true)
    done(response({ task, output: '旧' }))
    await delayed
    appendDelta(delta)
    expect(outputFor(scope, 't')).toBe('完整')
  })

  it('原任务继续后保留前轮消息，只把新增量显示在本轮气泡，详情显示合并结果', async () => {
    const first = { ...task, status: 'COMPLETED' as const, startedAt: 10 }
    const next = { ...task, turnId: 'next', startedAt: 30 }
    const history = [message('1', 'USER', '请修改'), { ...message('2', 'ASSISTANT', '第一轮'), createdAt: 20 }]
    trackTask(first)
    fetchMock.mockResolvedValueOnce(response({ task: first, output: '第一轮' }))
    await readOutput('t', true)
    trackTask({ ...first, status: 'QUEUED', startedAt: null, turnId: null })
    expect(outputFor(scope, 't')).toBeUndefined()
    trackTask(next, true)
    appendDelta({ ...delta, delta: '第二轮' })
    trackTask(next, true)
    appendDelta({ ...delta, delta: '完成' })
    const list = timeline(thread, history, [{ ...row, startedAt: 30 }])
    expect(list.map(m => m.content)).toEqual(['请修改', '第一轮', '第二轮完成'])
    expect(list.at(-1)?.id).toBe('temp-t')
    expect(outputFor(next, 't')).toBe('第一轮第二轮完成')
    expect(outputFor(first, 't')).toBeUndefined()
    history.push({ ...message('3', 'ASSISTANT', '第二轮'), createdAt: 35 }, message('4', 'USER', '补充'))
    fetchMock.mockResolvedValueOnce(response({ task: { ...next, status: 'COMPLETED' }, output: '第一轮第二轮定稿' }))
    await readOutput('t', true)
    const saved = timeline(thread, history, [{ ...row, startedAt: 30, status: 'COMPLETED' }])
    expect(saved.map(m => [m.id, m.content])).toEqual([
      ['1', '请修改'], ['2', '第一轮'], ['3', '第二轮定稿'], ['4', '补充'],
    ])
  })

  it('自动继续时上一轮终态快照晚到不能改变新轮，重连后只展示本轮增量', async () => {
    let complete!: (r: Response) => void
    trackTask({ ...task, startedAt: 1 })
    fetchMock.mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    const delayed = readOutput('t', true)
    const next = { ...task, startedAt: 10, turnId: 'later' }
    trackTask(next, true)
    appendDelta(delta)
    complete(response({ task: { ...task, status: 'COMPLETED', startedAt: 1 }, output: '旧内容' }))
    await delayed
    expect(outputFor(next, 't')).toBe('雨')
    markDisconnected()
    fetchMock.mockResolvedValueOnce(response({ task: next, output: '旧内容雨停' }))
    await readOutput('t')
    const list = timeline(thread, [message('1', 'ASSISTANT', '旧内容')], [{ ...row, startedAt: 10 }])
    expect(list.map(m => m.content)).toEqual(['旧内容', '雨停'])
  })
})
