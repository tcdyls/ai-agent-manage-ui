import { reactive } from 'vue'
import { api } from './api'
import type { Task, TaskResult } from './types'

type Scope = Pick<Task, 'agentId' | 'conversationId'>
type Delta = Scope & { taskId: string, delta: string }
type Owner = Scope & { mode: 'live' | 'snapshot' | 'finishing' | 'done' }

export const streams = reactive<Record<string, string>>({})
const owners = reactive(new Map<string, Owner>())

function matches(owner: Scope, scope: Scope) {
  return owner.agentId === scope.agentId && owner.conversationId === scope.conversationId
}

export function outputFor(scope: Scope, taskId: string) {
  const owner = owners.get(taskId)
  return owner && matches(owner, scope) ? streams[taskId] : undefined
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
  const { id, agentId, conversationId } = task
  if (task.status === 'QUEUED' || owners.has(id)) return
  owners.set(id, { agentId, conversationId, mode: fromStart ? 'live' : 'snapshot' })
}

// 用独立请求版本丢弃迟到的快照，终态请求发出时立即阻止旧增量覆盖结果。
const latest = new Map<string, symbol>()
export async function readOutput(id: string, final = false) {
  const owner = owners.get(id)
  if (!owner || owner.mode === 'done' || (!final && owner.mode !== 'snapshot')) return
  const request = Symbol()
  latest.set(id, request)
  if (final) owner.mode = 'finishing'
  try {
    const result = await api<TaskResult>('/api/tasks/' + id + '/result', { agentId: owner.agentId })
    if (owners.get(id) !== owner || latest.get(id) !== request) return
    if (result.task.id !== id || !matches(owner, result.task)) throw new Error('任务与会话归属不一致')
    streams[id] = result.output
    owner.mode = activeStatus(result.task.status) ? 'snapshot' : 'done'
    return result.task
  } catch (error) {
    if (latest.get(id) === request) owner.mode = 'snapshot'
    throw error
  } finally {
    if (latest.get(id) === request) latest.delete(id)
  }
}
