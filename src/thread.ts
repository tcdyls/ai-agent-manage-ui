import { api } from './api'
import { streamFor } from './streams'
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

// 继续原任务时 taskId 不变，但每轮会生成独立的助手消息。用户追加指令不代表轮次边界。
export function timeline(thread: Thread, messages: Message[], tasks: TaskSummary[]) {
  const scope = { agentId: thread.agentId, conversationId: thread.id }
  const replies = new Map<string, number[]>()
  const rows = messages.slice()
  messages.forEach((m, index) => {
    if (m.role !== 'ASSISTANT') return
    const indices = replies.get(m.taskId) ?? []
    indices.push(index)
    replies.set(m.taskId, indices)
  })
  for (const item of tasks.slice().reverse()) {
    const stream = streamFor(scope, item.taskId)
    const indices = replies.get(item.taskId) ?? []
    const last = indices.at(-1)
    // task.started 可早于列表刷新和首次落库，旧轮消息必须保持原样。
    const startedAt = Math.max(item.startedAt ?? 0, stream?.startedAt ?? 0)
    const queued = stream?.mode === 'queued' || (item.status === 'QUEUED' && !stream?.startedAt)
    const current = last !== undefined && !queued && messages[last].createdAt >= startedAt
    let output = stream?.text
    if (item.startedAt != null && stream?.startedAt != null && stream.startedAt < item.startedAt) output = undefined
    if (stream?.cumulative && output) {
      // 完整结果含所有轮次。历史与快照不一致时等待下次补查，不能把整段塞进最新气泡。
      const previous = (current ? indices.slice(0, -1) : indices).map(i => messages[i].content).join('')
      output = output.startsWith(previous) ? output.slice(previous.length) : undefined
    }
    if (current) {
      const saved = messages[last]
      if (output !== undefined && (stream?.mode === 'done' || output.startsWith(saved.content))) {
        rows[last] = { ...saved, content: output }
      }
      continue
    }
    if (output || ['RUNNING', 'QUEUED', 'INTERRUPTING', 'WAITING_APPROVAL', 'SAVING', 'PENDING_REVIEW', 'CANCELLED', 'FAILED', 'INTERRUPTED'].includes(item.status)) {
      rows.push({ id: 'temp-' + item.taskId, conversationId: thread.id, taskId: item.taskId,
        createdAt: startedAt || item.createdAt, role: 'ASSISTANT', content: output ?? '' })
    }
  }
  return rows
}
