import { reactive } from 'vue'
import { api, origin } from './api'
import { activeStatus, appendDelta, markDisconnected, readOutput, removeOutputs, streams, trackTask } from './streams'
import type { Agent, Auth, Conversation, Delivery, Task } from './types'

const selected = new Map<string, string>()
export const store = reactive({
  agents: [] as Agent[],
  conversations: {} as Record<string, Conversation[]>,
  agentId: '',
  conversationId: '',
  drafts: {} as Record<string, string>,
  deliveries: {} as Record<string, Delivery>,
  approvalCount: 0,
  unreadCount: 0,
  approvalRevision: 0,
  notificationRevision: 0,
  monitorRevision: 0,
  handoffRevision: 0,
  experienceRevision: 0,
  checkpointRevision: 0,
  continuationRevision: 0,
  auth: undefined as Auth | undefined,
  revision: 0,
  loading: true,
  connectionError: '',
  online: false,
  toast: null as null | { message: string, error: boolean },
  streams,
  get currentAgent(): Agent | undefined {
    return this.agents.find(a => a.id === this.agentId)
  },
  get currentConversation(): Conversation | undefined {
    return this.conversations[this.agentId]?.find(c => c.id === this.conversationId)
  },
})

let toastTimer: ReturnType<typeof setTimeout>
export function notify(message: string, error = false) {
  clearTimeout(toastTimer)
  store.toast = { message, error }
  toastTimer = setTimeout(() => { store.toast = null }, error ? 6500 : 3000)
}

export function showError(error: unknown) {
  notify(error instanceof Error ? error.message : '操作失败，请重试', true)
}

export function select(agentId: string, conversationId?: string) {
  const list = store.conversations[agentId] ?? []
  const previous = conversationId ?? selected.get(agentId)
  const next = list.find(c => c.id === previous) ?? list.find(c => !c.archived)
  store.agentId = agentId
  store.conversationId = next?.id ?? ''
  if (next) selected.set(agentId, next.id)
}

function forget(agentId: string) {
  selected.delete(agentId)
  removeOutputs(agentId)
  for (const drafts of [store.drafts, store.deliveries]) {
    for (const key of Object.keys(drafts)) {
      if (key.startsWith(agentId + '/')) delete drafts[key]
    }
  }
  delete store.conversations[agentId]
  store.agents = store.agents.filter(a => a.id !== agentId)
  if (store.agentId === agentId) select(store.agents[0]?.id ?? '')
}

// 归档与未归档各自分页。看板跳转也需能定位到较早的会话。
async function listConversations(agentId: string, archived: boolean) {
  const byId = new Map<string, Conversation>()
  for (let offset = 0; ; offset += 100) {
    const page = await api<Conversation[]>('/api/agents/' + agentId + '/conversations?archived=' + archived + '&limit=100&offset=' + offset)
    for (const item of page) if (item.agentId === agentId) byId.set(item.id, item)
    if (page.length < 100) return [...byId.values()]
  }
}

// 表单保存和 SSE 可能同时刷新，让等待方都拿到最后一次请求的结果。
const pending = new Map<string, Promise<void>>()
function refresh(key: string, read: () => Promise<void>) {
  const previous = pending.get(key)
  const running = (previous ? previous.catch(() => {}).then(read) : read())
    .finally(() => { if (pending.get(key) === running) pending.delete(key) })
  pending.set(key, running)
  return running
}

export function refreshConversations(agentId: string) {
  return refresh(agentId, async () => {
    const [current, archived] = await Promise.all([listConversations(agentId, false), listConversations(agentId, true)])
    if (!store.agents.some(a => a.id === agentId)) return
    store.conversations[agentId] = [...current, ...archived]
    if (store.agentId === agentId) select(agentId, store.conversationId)
  })
}

export function refreshAgents(includeHistory = false) {
  return refresh('agents', async () => {
    const agents = await api<Agent[]>('/api/agents')
    for (const agent of store.agents) {
      if (!agents.some(a => a.id === agent.id)) forget(agent.id)
    }
    store.agents = agents
    if (!store.currentAgent) select(agents[0]?.id ?? '')
    // 改名、启停和队列事件只更新助手信息。首次进入及重连才补查全部历史。
    const missing = agents.filter(a => includeHistory || !store.conversations[a.id])
    await Promise.all(missing.map(a => refreshConversations(a.id)))
  })
}

let authRead = 0
export async function refreshAuth() {
  const version = ++authRead
  const result = await api<Auth>('/api/auth/status')
  if (version === authRead) store.auth = result
}

// 审批按版本、通知按消息独立计数，筛选或已读不会影响另一侧角标。
export function refreshApprovals() {
  const revision = ++store.approvalRevision
  api<{ pending: number }>('/api/approvals/statistics').then(stats => {
    if (revision === store.approvalRevision) store.approvalCount = stats.pending
  }).catch(showError)
}

export function refreshNotifications() {
  const revision = ++store.notificationRevision
  api<{ unread: number }>('/api/notifications/statistics').then(stats => {
    if (revision === store.notificationRevision) store.unreadCount = stats.unread
  }).catch(showError)
}

// 弹窗仅在可见时补查，避免把原始采样和交接正文常驻在共享状态中。
export function refreshMonitors() { store.monitorRevision++ }
export function refreshHandoffs() { store.handoffRevision++ }
function refreshExperiences() { store.experienceRevision++ }
function refreshCheckpoints() { store.checkpointRevision++ }
function refreshContinuations() { store.continuationRevision++ }

// 一次动作可能连续产生状态、建议、通知和计数事件。合并同类刷新。
let centerTimer: ReturnType<typeof setTimeout> | undefined
const centers = new Set<() => void>()
function scheduleCenters(...callbacks: (() => void)[]) {
  for (const callback of callbacks) centers.add(callback)
  if (centerTimer) return
  centerTimer = setTimeout(() => {
    centerTimer = undefined
    centers.forEach(refresh => refresh())
    centers.clear()
  }, 140)
}

export async function reload() {
  try {
    await Promise.all([refreshAuth(), refreshAgents(true)])
    store.connectionError = ''
    store.revision++
    refreshApprovals()
    refreshNotifications()
    refreshMonitors()
    refreshHandoffs()
    refreshExperiences()
    refreshCheckpoints()
    refreshContinuations()
  } catch (error) {
    store.connectionError = error instanceof Error ? error.message : '后端暂不可用'
  } finally {
    store.loading = false
  }
}

let eventTimer: ReturnType<typeof setTimeout> | undefined
let allAgents = false
const changed = new Set<string>()
function schedule(agentId?: string, all = false) {
  if (agentId) changed.add(agentId)
  allAgents ||= all
  if (eventTimer) return
  eventTimer = setTimeout(() => {
    eventTimer = undefined
    const ids = [...changed].filter(id => store.agents.some(a => a.id === id))
    const request = Promise.all([allAgents ? refreshAgents() : undefined, ...ids.map(refreshConversations)])
    changed.clear()
    allAgents = false
    store.revision++
    request.catch(showError)
  }, 140)
}

export function taskChanged(task: Task) {
  if (!store.agents.some(a => a.id === task.agentId)) return
  schedule(task.agentId)
  // 写操作的返回与事件可以乱序。列表和控制按钮以最新查询为准。
  if (!activeStatus(task.status)) {
    trackTask(task)
    readOutput(task.id, true).catch(showError)
  }
}

const events = [
  'agent.created', 'agent.updated', 'agent.enabled', 'agent.disabled', 'agent.deleted', 'agent.status',
  'auth.changed', 'conversation.updated', 'message.delta', 'task.queue.changed', 'task.started',
  'task.queued', 'task.completed', 'task.interrupted', 'task.failed', 'task.reviewed',
  'task.waiting_approval', 'task.saving', 'approval.created', 'approval.updated', 'artifact.created',
  'notification.created', 'notification.read', 'notification.count.changed',
  'monitor.rule.changed', 'monitor.state.changed', 'monitor.event.created', 'monitor.advice.updated',
  'handoff.created', 'handoff.updated',
  'experience.changed', 'task.checkpoint.changed', 'continuation.created',
]

export function handleEvent(name: string, raw: string) {
  const data = JSON.parse(raw)
  switch (name) {
    case 'experience.changed':
      // 确认经验不增加版本号，不能只对版本变化做响应。
      scheduleCenters(refreshExperiences)
      break
    case 'task.checkpoint.changed':
      // 早期任务的进度也可能影响当前详情和正在核对的续接材料。
      scheduleCenters(refreshCheckpoints)
      break
    case 'continuation.created':
      scheduleCenters(refreshContinuations)
      schedule(data.agentId)
      break
    case 'notification.created':
    case 'notification.read':
    case 'notification.count.changed':
      scheduleCenters(refreshNotifications)
      break
    case 'monitor.rule.changed':
      if (data.deleted) scheduleCenters(refreshNotifications)
      scheduleCenters(refreshMonitors)
      break
    case 'monitor.state.changed':
    case 'monitor.event.created':
    case 'monitor.advice.updated':
      scheduleCenters(refreshMonitors)
      break
    case 'handoff.created':
    case 'handoff.updated':
      // 交接只推送接收方摘要，不能当成完整任务快照传给 taskChanged。
      scheduleCenters(refreshHandoffs)
      schedule(data.agentId)
      break
    case 'approval.created':
    case 'approval.updated':
    case 'artifact.created':
      // 这些事件的 ID 不代表任务快照，必须重新取任务详情才能确定当前审批版本。
      scheduleCenters(refreshApprovals)
      schedule(data.agentId)
      break
    case 'message.delta':
      if (store.agents.some(a => a.id === data.agentId)) appendDelta(data)
      break
    case 'auth.changed':
      authRead++
      store.auth = data
      scheduleCenters(refreshNotifications, refreshMonitors)
      schedule(undefined, true)
      break
    case 'agent.status': {
      const agent = store.agents.find(a => a.id === data.agentId)
      if (agent) agent.status = data.status
      break
    }
    case 'agent.deleted':
      forget(data.agentId)
      scheduleCenters(refreshApprovals, refreshNotifications, refreshMonitors, refreshHandoffs,
        refreshExperiences, refreshCheckpoints, refreshContinuations)
      schedule(undefined, true)
      break
    case 'agent.enabled':
    case 'agent.disabled':
      scheduleCenters(refreshMonitors, refreshHandoffs)
      schedule(undefined, true)
      break
    case 'conversation.updated':
      schedule(data.agentId)
      break
    default:
      if (name.startsWith('agent.') || name === 'task.queue.changed') schedule(undefined, true)
      else {
        // 续接记录展示目标任务的当前状态，任务结束时不会再推 continuation.created。
        if (data.sourceType === 'USER' && data.sourceId) scheduleCenters(refreshContinuations)
        if (name === 'task.started') trackTask(data, true)
        if (name === 'task.waiting_approval' || name === 'task.saving' || data.fileName) scheduleCenters(refreshApprovals)
        taskChanged(data)
      }
  }
}

// 连接独立于布局及会话生命周期。断开时保留已显示的正文。
export function connect() {
  const source = new EventSource(origin + '/api/events')
  let first = true
  source.onopen = () => {
    store.online = true
    if (!first || !store.loading) void reload()
    first = false
  }
  source.onerror = () => {
    store.online = false
    markDisconnected()
    first = false
  }
  for (const name of events) {
    source.addEventListener(name, event => {
      try {
        handleEvent(name, (event as MessageEvent).data)
      } catch (error) {
        console.error('[Orbit] 事件解析失败', name, error)
        schedule(undefined, true)
      }
    })
  }
  void reload()
  return () => {
    clearTimeout(eventTimer)
    clearTimeout(centerTimer)
    centerTimer = undefined
    centers.clear()
    clearTimeout(toastTimer)
    source.close()
  }
}
