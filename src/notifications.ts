import { api } from './api'

export const notificationTypes = {
  TASK_COMPLETED: '任务完成', TASK_FAILED: '任务失败', TASK_INTERRUPTED: '任务中断',
  TASK_CANCELLED: '任务取消', APPROVAL_REQUIRED: '待审批', REVIEW_REQUIRED: '待核对',
  AUTH_REQUIRED: '账号授权', USAGE_LIMIT: '额度不足',
  MONITOR_WARNING: '监控预警', MONITOR_CRITICAL: '严重告警', MONITOR_RECOVERED: '监控恢复',
  MONITOR_STALE: '采集断流', ADVICE_READY: '建议已生成', ADVICE_FAILED: '建议生成失败',
  HANDOFF_CREATED: '收到交接',
}

export const desktopStatuses = {
  DISABLED: '桌面提醒已关闭', PENDING: '桌面投递待确认', SUBMITTED: '已提交 Windows',
  FAILED: '桌面投递失败', UNAVAILABLE: '桌面环境不可用',
}

export const settingsLabels = {
  desktopEnabled: '启用 Windows 桌面提醒',
  taskCompleted: '任务完成',
  taskFailed: '任务失败',
  taskInterrupted: '任务中断或取消（含拒绝保存）',
  approvalRequired: '文件待审批',
  reviewRequired: '结果待人工核对',
  authRequired: '账号授权异常或额度不足',
}
export type NotificationSettings = Record<keyof typeof settingsLabels, boolean>
export interface Notice {
  id: string
  type: keyof typeof notificationTypes
  agentId: string | null
  conversationId: string | null
  taskId: string | null
  approvalId: string | null
  artifactId: string | null
  ruleId?: string | null
  eventId?: string | null
  adviceId?: string | null
  handoffId?: string | null
  title: string
  content: string
  createdAt: number
  read: boolean
  readAt: number | null
  desktopStatus: keyof typeof desktopStatuses
}

export interface NotificationFilters {
  agentId: string
  type: Notice['type'] | ''
  read: '' | 'true' | 'false'
}
export interface NotificationStatistics { total: number, unread: number, read: number }
export interface NotificationPage { items: Notice[], page: number, pageSize: number, total: number }

// 统计覆盖所选角色和类型的所有消息，不能跟随列表的已读筛选和分页。
export async function fetchNotifications(filters: NotificationFilters, page: number, pageSize: number) {
  const query = new URLSearchParams()
  if (filters.agentId) query.set('agentId', filters.agentId)
  if (filters.type) query.set('type', filters.type)
  const statistics = '/api/notifications/statistics' + (query.size ? '?' + query : '')
  if (filters.read) query.set('read', filters.read)
  query.set('page', String(page))
  query.set('pageSize', String(pageSize))
  const [result, stats] = await Promise.all([
    api<NotificationPage>('/api/notifications?' + query),
    api<NotificationStatistics>(statistics),
  ])
  return { result, stats }
}

export function markRead(id: string) {
  return api<Notice>('/api/notifications/' + encodeURIComponent(id) + '/read', { method: 'POST' })
}

// 账号级操作必须由独立的确认入口触发，不能将缺失的单条 ID 当作全部已读。
export function markAllRead() {
  return api<{ updated: number }>('/api/notifications/read-all', { method: 'POST' })
}

// 从通知本身取角色和版本。完成通知也可能有审批 ID，仍应跳转到任务结果。
export function notificationTarget(item: Notice) {
  const { type, agentId, approvalId, taskId, conversationId } = item
  if (type === 'AUTH_REQUIRED' || type === 'USAGE_LIMIT') return { kind: 'account' } as const
  if (!agentId) return null
  // 新通知也可能携带 taskId。优先核对事件、建议或交接的实际状态。
  if (type === 'HANDOFF_CREATED') {
    return item.handoffId ? { kind: 'handoff', agentId, id: item.handoffId } as const : null
  }
  if (type === 'ADVICE_READY' || type === 'ADVICE_FAILED') {
    return item.adviceId ? { kind: 'advice', agentId, id: item.adviceId } as const : null
  }
  if (type.startsWith('MONITOR_')) {
    if (item.eventId) return { kind: 'event', agentId, id: item.eventId } as const
    return item.ruleId ? { kind: 'rule', agentId, id: item.ruleId } as const : null
  }
  if (type === 'APPROVAL_REQUIRED' && approvalId) {
    return { kind: 'approval', agentId, approvalId, taskId: taskId ?? '' } as const
  }
  if (taskId) return { kind: 'task', agentId, conversationId: conversationId ?? '', taskId } as const
  return null
}

// 只接受完整的七个布尔字段，避免漏传关闭项或把服务端附加信息回写。
function settingsFields(source: NotificationSettings): NotificationSettings {
  const settings = {} as NotificationSettings
  for (const key of Object.keys(settingsLabels) as (keyof NotificationSettings)[]) {
    if (typeof source?.[key] !== 'boolean') throw new Error('桌面提醒设置不完整，请重新加载。')
    settings[key] = source[key]
  }
  return settings
}

export async function getSettings() {
  return settingsFields(await api<NotificationSettings>('/api/notification-settings'))
}

export async function saveSettings(values: NotificationSettings) {
  return settingsFields(await api<NotificationSettings>('/api/notification-settings', {
    method: 'PUT', body: settingsFields(values),
  }))
}
