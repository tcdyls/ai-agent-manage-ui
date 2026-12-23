import { api } from './api'
import { outputFor } from './streams'
import type { Conversation, Message, Task, TaskPage, TaskSummary } from './types'

type Thread = Pick<Conversation, 'id' | 'agentId'>

// 回复在原消息上更新，不能仅从最后一条追加指令之后读取。重新进入会话从 0 补齐历史。
export async function history(thread: Thread) {
  const messages = new Map<string, Message>()
  let cursor = '0'
  for (;;) {
    const page = await api<Message[]>('/api/conversations/' + thread.id + '/messages?limit=100&afterId=' + cursor,
      { agentId: thread.agentId })
    for (const m of page) if (m.conversationId === thread.id) messages.set(m.id, m)
    if (page.length < 100) break
    const next = page[page.length - 1].id
    if (next === cursor) throw new Error('消息游标未更新，请刷新后重试')
    cursor = next
  }
  return [...messages.values()]
}

export async function threadTasks(thread: Thread) {
  const query = new URLSearchParams({ conversationId: thread.id, agentId: thread.agentId, pageSize: '100' })
  const tasks = new Map<string, TaskSummary>()
  for (let page = 1; ; page++) {
    const result = await api<TaskPage>('/api/tasks?' + query + '&page=' + page)
    for (const t of result.items) {
      if (t.conversationId === thread.id && t.agentId === thread.agentId) tasks.set(t.taskId, t)
    }
    if (!result.items.length || page * 100 >= result.total) return [...tasks.values()]
  }
}

// 最近提交的任务可以仍在排队，只向实际运行且已获得 turnId 的任务开放控制。
export async function runningTask(tasks: TaskSummary[]) {
  const running = tasks.find(t => t.status === 'RUNNING' || t.status === 'INTERRUPTING')
  if (!running) return
  const task = await api<Task>('/api/tasks/' + running.taskId, { agentId: running.agentId })
  if (task.id === running.taskId && task.agentId === running.agentId && task.conversationId === running.conversationId
    && (task.status === 'RUNNING' || task.status === 'INTERRUPTING')) return task
}

// 同一任务允许多次追加用户消息。只替换助手回复，原来的显示顺序和消息 ID 保持不变。
export function timeline(thread: Thread, messages: Message[], tasks: TaskSummary[]) {
  const scope = { agentId: thread.agentId, conversationId: thread.id }
  const displayed = new Set<string>()
  const rows = messages.map(m => {
    if (m.role === 'USER') return m
    displayed.add(m.taskId)
    const output = outputFor(scope, m.taskId)
    return output === undefined ? m : { ...m, content: output }
  })
  for (const item of tasks.slice().reverse()) {
    if (displayed.has(item.taskId)) continue
    const output = outputFor(scope, item.taskId)
    if (output || ['RUNNING', 'QUEUED', 'INTERRUPTING', 'WAITING_APPROVAL', 'SAVING', 'PENDING_REVIEW', 'CANCELLED', 'FAILED', 'INTERRUPTED'].includes(item.status)) {
      rows.push({ id: 'temp-' + item.taskId, conversationId: thread.id, taskId: item.taskId,
        createdAt: item.startedAt ?? item.createdAt, role: 'ASSISTANT', content: output ?? '' })
    }
  }
  return rows
}
