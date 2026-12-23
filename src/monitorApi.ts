import { api } from './api'
import type {
  Advice, MonitorDetail, MonitorEvent, MonitorKind, MonitorRule, MonitorTarget,
  Receipt, RuleDefinition, sampleBody,
} from './monitor'

export interface MonitorFilters {
  agentId: string
  status: string
  state: string
  type: string
  ruleId: string
  eventId: string
}
export interface MonitorPage<T> { items: T[], page: number, pageSize: number, total: number }
export interface EventCounts { total: number, warning: number, critical: number, recovered: number, stale: number }

const rules = '/api/monitor-rules'
const events = '/api/monitor-events'
const advices = '/api/monitor-advices'
const allowedFilters = {
  rule: ['agentId', 'status', 'state'],
  event: ['agentId', 'ruleId', 'type'],
  advice: ['agentId', 'ruleId', 'eventId', 'status'],
} as const

export async function monitorPage(kind: MonitorKind, filters: MonitorFilters, page: number, scoped: boolean) {
  const query = new URLSearchParams()
  for (const key of allowedFilters[kind]) {
    if (filters[key].trim()) query.set(key, filters[key].trim())
  }
  const counts = events + '/statistics' + (query.size ? '?' + query : '')
  query.set('page', String(page))
  query.set('pageSize', '20')
  if (kind === 'rule') return { kind, data: await api<MonitorPage<MonitorRule>>(rules + '?' + query) } as const
  if (kind === 'advice') return { kind, data: await api<MonitorPage<Advice>>(advices + '?' + query) } as const
  // 单规则历史使用角色头，全局事件统计仍绑定相同的查询条件。
  let path = events
  if (scoped) {
    path = rules + '/' + encodeURIComponent(filters.ruleId) + '/events'
    query.delete('agentId')
    query.delete('ruleId')
  }
  const [data, stats] = await Promise.all([
    api<MonitorPage<MonitorEvent>>(path + '?' + query, scoped ? { agentId: filters.agentId } : {}),
    api<EventCounts>(counts),
  ])
  return { kind, data, stats } as const
}

function detail<T extends { id: string, agentId: string }>(path: string, agentId: string, id: string) {
  return api<T>(path + '/' + encodeURIComponent(id), { agentId }).then(data => {
    if (data.id !== id || data.agentId !== agentId) throw new Error('资源归属已变化，请刷新后重试。')
    return data
  })
}

export function loadRule(agentId: string, id: string) {
  return detail<MonitorRule>(rules, agentId, id)
}

// 不按规则最近一次模型任务猜测建议。手动分析、风险升级和恢复都可能让旧结果失效。
export async function monitorDetail({ kind, agentId, id }: MonitorTarget): Promise<MonitorDetail> {
  if (kind === 'advice') {
    const advice = await detail<Advice>(advices, agentId, id)
    const [rule, event] = await Promise.all([
      loadRule(agentId, advice.ruleId), detail<MonitorEvent>(events, agentId, advice.eventId),
    ])
    return { rule, event, advice }
  }
  let event = kind === 'event' ? await detail<MonitorEvent>(events, agentId, id) : undefined
  const rule = await loadRule(agentId, event?.ruleId ?? id)
  const eventId = event?.id ?? rule.currentEventId
  if (!eventId || (event && !['WARNING', 'CRITICAL'].includes(event.type))) return { rule, event }
  const query = new URLSearchParams({ agentId, ruleId: rule.id, eventId, page: '1', pageSize: '1' })
  const [trigger, attempts] = await Promise.all([
    event ?? detail<MonitorEvent>(events, agentId, eventId),
    api<MonitorPage<Advice>>(advices + '?' + query),
  ])
  event = trigger
  const advice = attempts.items.find(item => item.agentId === agentId && item.ruleId === rule.id && item.eventId === eventId)
  return { rule, event, advice }
}

export function saveRule(agentId: string, definition: RuleDefinition, id: string | undefined, enabled: boolean) {
  return id
    ? api<MonitorRule>(rules + '/' + encodeURIComponent(id), { agentId, method: 'PUT', body: definition })
    : api<MonitorRule>(rules, { agentId, method: 'POST', body: { ...definition, enabled } })
}

export function changeRule(rule: MonitorRule, action: 'enable' | 'pause' | 'disable') {
  return api<MonitorRule>(rules + '/' + encodeURIComponent(rule.id) + '/' + action, { method: 'POST', agentId: rule.agentId })
}

export function deleteRule(rule: MonitorRule) {
  return api<void>(rules + '/' + encodeURIComponent(rule.id), { method: 'DELETE', agentId: rule.agentId })
}

export function submitSample(rule: MonitorRule, body: ReturnType<typeof sampleBody>) {
  return api<Receipt>(rules + '/' + encodeURIComponent(rule.id) + '/samples', { method: 'POST', agentId: rule.agentId, body })
}

export function analyze(event: MonitorEvent) {
  return api<Advice>(events + '/' + encodeURIComponent(event.id) + '/analyze', { method: 'POST', agentId: event.agentId })
}
