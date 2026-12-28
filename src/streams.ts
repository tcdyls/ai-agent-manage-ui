import { reactive } from 'vue'
import { api } from './api'
import type { Task, TaskResult } from './types'

type Scope = Pick<Task, 'agentId' | 'conversationId'>
type Delta = Scope & { taskId: string, delta: string }
type Owner = Scope & {
  mode: 'queued' | 'live' | 'snapshot' | 'finishing' | 'done'
  startedAt?: number | null
  turnId?: string | null
  // SSE 只含本轮正文，/result 则按消息顺序拼接所有轮次。
  cumulative?: boolean
  previous?: string
}

export const streams = reactive<Record<string, string>>({})
const owners = reactive(new Map<string, Owner>())

function matches(owner: Scope, scope: Scope) {
  return owner.agentId === scope.agentId && owner.conversationId === scope.conversationId
}

export function streamFor(scope: Scope, taskId: string) {
  const owner = owners.get(taskId)
  if (!owner || !matches(owner, scope)) return
  return { ...owner, text: streams[taskId] }
}

export function outputFor(scope: Scope & Partial<Pick<Task, 'startedAt' | 'turnId'>>, taskId: string) {
  const stream = streamFor(scope, taskId)
  if (!stream || stream.text === undefined) return
  if (stream.startedAt != null && scope.startedAt != null && stream.startedAt !== scope.startedAt) return
  if (stream.turnId && scope.turnId && stream.turnId !== scope.turnId) return
  return !stream.cumulative && stream.previous ? stream.previous + stream.text : stream.text
}

// 只在连续收到事件时拼接增量。中途进入或重连后，服务端没有提供可定位的偏移量。
export function appendDelta(event: Delta) {
  const { agentId, conversationId, taskId, delta } = event
  const owner = owners.get(taskId)
  if (owner && (!matches(owner, event) || owner.mode !== 'live')) return
  if (!owner) owners.set(taskId, { agentId, conversationId, mode: 'live' })
  streams[taskId] = (streams[taskId] ?? '') + delta
}

export function markDisconnected() {
  for (const owner of owners.values()) {
    if (owner.mode === 'live') owner.mode = 'snapshot'
  }
}

export function removeOutputs(agentId: string) {
  for (const [id, owner] of owners) {
    if (owner.agentId === agentId) {
      owners.delete(id)
      delete streams[id]
    }
  }
}

export function activeStatus(status: Task['status']) {
  return status === 'RUNNING' || status === 'INTERRUPTING' || status === 'QUEUED'
}

export function pendingSnapshots(scope: Scope) {
  return [...owners].filter(([, owner]) => matches(owner, scope) && owner.mode === 'snapshot').map(([id]) => id)
}

export function trackTask(task: Task, fromStart = false) {
  const { id, agentId, conversationId, startedAt, turnId } = task
  const old = owners.get(id)
  if (old && !matches(old, task)) return
  // 继续原任务会复用 ID。排队响应可能晚于启动事件，不能清掉已开始的新轮次。
  if (task.status === 'QUEUED') {
    if (!old || (old.mode !== 'done' && old.mode !== 'finishing')) return
    owners.set(id, { ...old, mode: 'queued', previous: outputFor(task, id) })
    delete streams[id]
    return
  }
  if (old && old.startedAt != null && startedAt != null && startedAt < old.startedAt) return
  const changed = old && ((startedAt != null && old.startedAt != null && startedAt > old.startedAt) ||
    (turnId && old.turnId && turnId !== old.turnId))
  if (old && !changed && old.mode !== 'queued') {
    // 增量先到，或者读取详情时 turnId 尚未生成，补齐身份即可。
    old.startedAt ??= startedAt
    old.turnId ??= turnId
    return
  }
  const previous = old?.mode === 'queued' ? old.previous : old && outputFor(old, id)
  // 更换对象同时使上轮在途 /result 的身份校验失效。
  owners.set(id, { agentId, conversationId, startedAt, turnId, previous, mode: fromStart ? 'live' : 'snapshot' })
  delete streams[id]
}

// 用独立请求版本丢弃迟到的快照，终态请求发出时立即阻止旧增量覆盖结果。
const latest = new Map<string, symbol>()
export async function readOutput(id: string, final = false) {
  const owner = owners.get(id)
  if (!owner || owner.mode === 'done' || owner.mode === 'queued' || (!final && owner.mode !== 'snapshot')) return
  const request = Symbol()
  latest.set(id, request)
  if (final) owner.mode = 'finishing'
  try {
    const result = await api<TaskResult>('/api/tasks/' + id + '/result', { agentId: owner.agentId })
    if (owners.get(id) !== owner || latest.get(id) !== request) return
    if (result.task.id !== id || !matches(owner, result.task)) throw new Error('任务与会话归属不一致')
    if ((owner.startedAt != null && result.task.startedAt != null && result.task.startedAt !== owner.startedAt) ||
      (owner.turnId && result.task.turnId && owner.turnId !== result.task.turnId)) {
      owner.mode = 'snapshot'
      return
    }
    streams[id] = result.output
    owner.cumulative = true
    owner.previous = undefined
    owner.mode = activeStatus(result.task.status) ? 'snapshot' : 'done'
    return result.task
  } catch (error) {
    if (latest.get(id) === request) owner.mode = 'snapshot'
    throw error
  } finally {
    if (latest.get(id) === request) latest.delete(id)
  }
}
