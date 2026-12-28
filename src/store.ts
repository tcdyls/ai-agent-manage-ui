import { reactive } from 'vue'
import { api, ApiError, origin } from './api'
import type { SkillCapabilities } from './skills'
import { forgetSkillDrafts } from './skillSelection'
import { inProject, type Project } from './projects'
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
  p5: null as boolean | null,
  p6: null as boolean | null,
  p7: null as boolean | null,
  skillCapabilities: undefined as SkillCapabilities | undefined,
  skillError: '',
  skillRevision: 0,
  privateSkillRevisions: new Map<string, number>(),
  taskSkillRevision: 0,
  cleanupRevision: 0,
  skillLog: { agentId: '', id: '', revision: 0 },
  // 角色可能在清理完成前就从列表消失，保留本窗口已知的清理归属。
  cleanups: new Map<string, string | undefined>(),
  operationRevision: 0,
  commandOutput: { id: '', revision: 0 },
  projects: [] as Project[],
  projectError: '',
  projectRevision: 0,
  projectFilter: '*',
  modelRevision: 0,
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
  // 从任务、通知等入口定位时恢复可见范围，不改变会话绑定。
  if (conversationId && list.some(c => c.id === conversationId && !inProject(c, store.projectFilter))) {
    store.projectFilter = '*'
  }
  const visible = list.filter(c => inProject(c, store.projectFilter))
  const previous = conversationId ?? selected.get(agentId)
  const next = visible.find(c => c.id === previous) ?? visible.find(c => !c.archived)
  store.agentId = agentId
  store.conversationId = next?.id ?? ''
  if (next) selected.set(agentId, next.id)
}

function forget(agentId: string) {
  store.privateSkillRevisions.delete(agentId)
  selected.delete(agentId)
  forgetSkillDrafts(agentId)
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
async function listConversations(agentId: string, archived: boolean, projectId?: string) {
  const byId = new Map<string, Conversation>()
  for (let offset = 0; ; offset += 100) {
    const query = new URLSearchParams({ archived: String(archived), limit: '100', offset: String(offset) })
    if (projectId) query.set('projectId', projectId)
    const page = await api<Conversation[]>('/api/agents/' + agentId + '/conversations?' + query)
    for (const item of page) if (item.agentId === agentId && (!projectId || item.projectId === projectId)) byId.set(item.id, item)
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

export function refreshConversations(agentId: string, projectId?: string) {
  return refresh(agentId, async () => {
    const [current, archived] = await Promise.all([listConversations(agentId, false, projectId), listConversations(agentId, true, projectId)])
    if (!store.agents.some(a => a.id === agentId)) return
    // 过滤请求不替换其他项目或无项目的历史，仍可从全局任务直接定位。
    const rest = projectId ? (store.conversations[agentId] ?? []).filter(c => c.projectId !== projectId) : []
    store.conversations[agentId] = [...current, ...archived, ...rest]
      .sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt))
    if (store.agentId === agentId) select(agentId, store.conversationId)
  })
}

export async function filterConversations(filter: string) {
  store.projectFilter = filter
  select(store.agentId)
  // 无项目没有独立查询参数，需要完整读取两个归档状态的所有分页。
  const id = filter === '*' || !filter ? undefined : filter
  await Promise.all(store.agents.map(a => refreshConversations(a.id, id)))
}

let projectRead = 0
export async function refreshProjects() {
  const request = ++projectRead
  try {
    const projects = await api<Project[]>('/api/projects')
    if (request !== projectRead) return
    if (!Array.isArray(projects)) throw new Error('项目列表格式异常，请重新同步。')
    store.projects = projects
    store.projectError = ''
    store.p5 = true
  } catch (cause) {
    if (request !== projectRead) return
    // 只有项目列表明确返回 404 才识别为旧版。网络故障不能绕过单模型验证。
    if (cause instanceof ApiError && cause.status === 404) {
      store.projects = []
      store.projectError = ''
      store.projectFilter = '*'
      store.p5 = false
    } else {
      store.projectError = (cause as Error).message
      if (store.p5 === false) store.p5 = null
    }
  } finally {
    if (request === projectRead) store.projectRevision++
  }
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
    if (!includeHistory && store.p5 && store.p6 == null && agents.length) await detectP6()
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
export function refreshOperations() { store.operationRevision++ }
export function refreshSkillViews() { store.skillRevision++ }
export function skillRevisionFor(agentId?: string) {
  return store.skillRevision + (agentId ? store.privateSkillRevisions.get(agentId) ?? 0 : 0)
}
const changedAgents = new Set<string>()
function refreshPrivateSkills() {
  for (const agentId of changedAgents) {
    store.privateSkillRevisions.set(agentId, (store.privateSkillRevisions.get(agentId) ?? 0) + 1)
  }
  changedAgents.clear()
}
function refreshTaskSkills() { store.taskSkillRevision++ }
export function refreshCleanupViews() { store.cleanupRevision++ }

// 公共库无须登录、项目或角色。仅能力路由缺失才可以退回旧协议。
let skillProbe = 0
export async function detectP7() {
  const current = ++skillProbe
  try {
    const caps = await api<SkillCapabilities>('/api/skills/capabilities')
    if (current !== skillProbe) return
    if (caps.apiVersion !== 7 || !Array.isArray(caps.runtimes) || typeof caps.scriptIsolationAvailable !== 'boolean' ||
        !caps.limits || ![caps.limits.maxSelected, caps.limits.maxTextBytes, caps.limits.maxFiles,
          caps.limits.maxSkillBytes, caps.limits.maxScanItems].every(value => Number.isSafeInteger(value) && value > 0)) {
      throw new Error('技能能力响应不完整或版本不受支持，请重新同步。')
    }
    store.skillCapabilities = caps
    store.p7 = true
    store.skillError = ''
  } catch (cause) {
    if (current !== skillProbe) return
    const absent = cause instanceof ApiError && cause.status === 404 && !cause.code.startsWith('SKILL_')
    store.p7 = absent ? false : null
    store.skillError = absent ? '' : (cause as Error).message
    if (absent) store.skillCapabilities = undefined
  }
}

// 只用无副作用的查询探测新契约。网络失败不能被当作旧版本继续审批。
let probe = 0
async function detectP6() {
  const current = ++probe
  if (!store.p5) {
    store.p6 = store.p5
    return
  }
  const agentId = store.agents[0]?.id
  if (!agentId && !store.projects.length) return
  try {
    if (agentId) await api('/api/command-executions?page=1&pageSize=1', { agentId })
    else await api('/api/projects/' + encodeURIComponent(store.projects[0].id) + '/capabilities')
    if (current === probe) store.p6 = true
  } catch (cause) {
    if (current !== probe) return
    if (cause instanceof ApiError && cause.status === 404 && !['PROJECT_NOT_FOUND', 'AGENT_NOT_FOUND'].includes(cause.code)) {
      store.p6 = false
    } else {
      store.p6 = null
      showError(new Error('无法核对项目执行能力，请重新同步。'))
    }
  }
}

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
    await Promise.all([refreshAuth(), refreshAgents(true), refreshProjects(), detectP7()])
    await detectP6()
    refreshSkillViews()
    refreshTaskSkills()
    refreshCleanupViews()
    refreshOperations()
    store.connectionError = ''
    store.revision++
    store.modelRevision++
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
    const request = Promise.all([allAgents ? refreshAgents() : undefined, ...ids.map(id => refreshConversations(id))])
    changed.clear()
    allAgents = false
    store.revision++
    request.catch(showError)
  }, 140)
}

export function taskChanged(task: Task) {
  if (!store.agents.some(a => a.id === task.agentId)) return
  if (task.status === 'QUEUED') trackTask(task)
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
  'project.created', 'project.updated', 'project.deleted', 'project.operation.finished',
  'task.step.started', 'task.step.completed', 'project.changes.proposed', 'project.changes.applied',
  'command.queued', 'command.started', 'command.output', 'command.completed', 'command.failed', 'command.cancelled',
  'skill.changed', 'skill.preference.changed', 'task.skills.changed',
  'skill.execution.changed', 'skill.execution.log', 'skill.cleanup.changed',
]

function refreshProjectHistory() {
  refreshAgents(true).then(() => { store.revision++ }).catch(showError)
}

export function handleEvent(name: string, raw: string) {
  const data = JSON.parse(raw)
  switch (name) {
    case 'skill.changed':
    case 'skill.preference.changed':
      // 一个页面可以同时管理非选中助手。按需重读各自空间，不把事件写入当前角色的数据。
      if (data.agentId && (name === 'skill.preference.changed' || data.scope === 'PRIVATE')) {
        changedAgents.add(data.agentId)
        scheduleCenters(refreshPrivateSkills)
      } else scheduleCenters(refreshSkillViews)
      break
    case 'task.skills.changed':
      scheduleCenters(refreshTaskSkills)
      break
    case 'skill.execution.changed':
      scheduleCenters(refreshTaskSkills, refreshOperations, refreshApprovals)
      schedule(data.agentId)
      break
    case 'skill.execution.log':
      store.skillLog = { agentId: data.agentId, id: data.executionId, revision: store.skillLog.revision + 1 }
      break
    case 'skill.cleanup.changed':
      scheduleCenters(refreshCleanupViews, refreshSkillViews)
      schedule(undefined, true)
      break
    case 'command.output':
      // 事件只提示有新输出，日志读取位置由各执行详情自己维护。
      store.commandOutput = { id: data.executionId, revision: store.commandOutput.revision + 1 }
      break
    case 'command.queued':
    case 'command.started':
    case 'command.completed':
    case 'command.failed':
    case 'command.cancelled':
    case 'task.step.started':
    case 'task.step.completed':
    case 'project.changes.proposed':
    case 'project.changes.applied':
      scheduleCenters(refreshOperations, refreshApprovals)
      if (name.startsWith('project.changes.')) scheduleCenters(refreshProjects)
      schedule(data.agentId)
      break
    case 'project.created':
    case 'project.updated':
    case 'project.deleted':
      scheduleCenters(refreshProjects, refreshProjectHistory)
      break
    case 'project.operation.finished':
      // 完成事件只有摘要，审批详情中的执行结果和目录状态需要分别补查。
      scheduleCenters(refreshProjects, refreshApprovals, refreshNotifications, refreshOperations)
      schedule(data.agentId)
      break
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
      store.modelRevision++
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
      scheduleCenters(refreshSkillViews)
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
  function visible() {
    if (document.visibilityState === 'visible' && store.p7 !== false) void reload()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visible)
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
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visible)
    clearTimeout(eventTimer)
    clearTimeout(centerTimer)
    centerTimer = undefined
    centers.clear()
    clearTimeout(toastTimer)
    source.close()
  }
}
