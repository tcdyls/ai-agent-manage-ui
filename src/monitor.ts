export const kinds = { rule: '监控规则', event: '事件历史', advice: '策略建议' }
export const statuses = { ENABLED: '监控中', PAUSED: '已暂停', DISABLED: '已停用', EXPIRED: '已到期' }
export const states = { WAITING_DATA: '等待新数据', NORMAL: '正常', WARNING: '预警', CRITICAL: '严重', STALE: '断流' }
export const eventTypes = { WARNING: '预警', CRITICAL: '严重', RECOVERED: '已恢复', STALE: '断流' }
export const adviceStatuses = {
  PENDING: '等待分析', GENERATING: '生成中', VALID: '有效', EXPIRED: '已失效', FAILED: '分析失败', SKIPPED: '已跳过',
}
export const analysisErrors: Record<string, string> = {
  AUTO_DISABLED: '未开启自动分析，可在风险仍有效时手动分析。',
  INVALID_ADVICE: '模型回复未通过结构或风险等级校验，不能作为策略建议。',
  NOT_LOGGED_IN: '请先登录账号。', AUTH_EXPIRED: '账号授权已过期。', UNVERIFIED: '请先验证模型。',
  USAGE_LIMIT: '套餐额度不足。', INTERRUPTED: '用户已中断分析。', CANCELLED: '分析任务已取消。',
}

export type MonitorKind = keyof typeof kinds
export type MonitorTarget = { kind: MonitorKind, id: string, agentId: string }
type Context = Record<string, number | boolean | string>
export interface RuleDefinition {
  name: string
  source: 'HTTP'
  target: string
  metric: string
  unit: string
  direction: 'BELOW' | 'ABOVE'
  warningThreshold: number
  criticalThreshold: number
  recoveryThreshold: number
  ttlSeconds: number
  autoAnalyze: boolean
  goal: string
  desktopEnabled: boolean
  stopAt: number | null
}
interface Reading {
  value: number | null
  observedAt: number | null
  receivedAt: number | null
  cycleId: string | null
}
export interface MonitorRule extends Omit<RuleDefinition, 'goal'>, Reading {
  id: string
  agentId: string
  status: keyof typeof statuses
  state: keyof typeof states
  version: number
  createdAt: number
  updatedAt: number
  currentEventId: string | null
  sampleId: string | null
  validUntil: number | null
  goal?: string
  context?: Context
}
export interface MonitorEvent extends Reading {
  id: string
  agentId: string
  ruleId: string
  ruleVersion: number
  type: keyof typeof eventTypes
  sampleId: string | null
  createdAt: number
  detectionMs: number | null
  context?: Context
}
export interface Advice {
  id: string
  agentId: string
  ruleId: string
  eventId: string
  riskLevel: 'WARNING' | 'CRITICAL'
  attempt: number
  taskId: string | null
  status: keyof typeof adviceStatuses
  summary: string | null
  recommendation: string | null
  reason: string | null
  alternative: string | null
  errorCode: string | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  expiredAt: number | null
  durationMs: number | null
}
export interface Receipt extends Reading {
  ruleId: string
  accepted: boolean
  duplicate: boolean
  state: MonitorRule['state']
  currentEventId: string | null
  eventId: string | null
  validUntil: number | null
}
export interface MonitorDetail {
  rule: MonitorRule
  event?: MonitorEvent
  advice?: Advice
}

export function monitorTime(time: number | null) {
  return time === null ? '—' : new Date(time).toLocaleString('zh-CN', { hour12: false })
}

// datetime-local 使用本机时区。编辑时保留原有秒与毫秒，避免保存其他字段时改变停止时间。
export function localStop(time: number | null) {
  if (time === null) return ''
  const date = new Date(time)
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, -1)
}

export function ruleStatus(rule: MonitorRule, now: number) {
  return rule.stopAt !== null && rule.stopAt <= now ? 'EXPIRED' : rule.status
}

// 恢复启用时后端可能保留上周期读数。等待状态与历史值都不能视作本次有效采样。
export function isCurrentReading(rule: MonitorRule, now: number) {
  return ruleStatus(rule, now) === 'ENABLED' && rule.state !== 'WAITING_DATA' && rule.state !== 'STALE'
    && rule.validUntil !== null && now < rule.validUntil && rule.value !== null
}

export function currentRisk({ rule, event }: MonitorDetail, now: number) {
  return !!event && (event.type === 'WARNING' || event.type === 'CRITICAL') && event.type === rule.state
    && event.agentId === rule.agentId && event.ruleId === rule.id && event.ruleVersion === rule.version
    && !!event.cycleId && event.cycleId === rule.cycleId && event.id === rule.currentEventId && isCurrentReading(rule, now)
}

export function validAdvice(detail: MonitorDetail, now: number) {
  const { rule, advice } = detail
  return !!advice && advice.status === 'VALID' && advice.expiredAt === null && advice.agentId === rule.agentId
    && advice.ruleId === rule.id && advice.eventId === rule.currentEventId && advice.riskLevel === rule.state
    && currentRisk(detail, now)
}

export function checkRule(values: RuleDefinition, now: number) {
  const { criticalThreshold: critical, warningThreshold: warning, recoveryThreshold: recovery } = values
  for (const [label, value, length] of [
    ['规则名称', values.name, 64], ['监控对象', values.target, 128], ['指标名称', values.metric, 64],
  ] as const) {
    if (!value.trim() || value.length > length) throw new Error(label + '不能为空且最多 ' + length + ' 个字符。')
  }
  if (values.unit.length > 32 || values.goal.length > 2000) throw new Error('单位最多 32 个字符，分析目标最多 2000 个字符。')
  if (![critical, warning, recovery].every(Number.isFinite)) throw new Error('三个阈值都必须是有限数字。')
  if (values.direction === 'BELOW' && !(critical < warning && warning < recovery)) {
    throw new Error('低值预警应满足严重阈值 < 预警阈值 < 恢复阈值。')
  }
  if (values.direction === 'ABOVE' && !(critical > warning && warning > recovery)) {
    throw new Error('高值预警应满足严重阈值 > 预警阈值 > 恢复阈值。')
  }
  if (!Number.isInteger(values.ttlSeconds) || values.ttlSeconds < 1 || values.ttlSeconds > 86400) {
    throw new Error('读数有效期须为 1 至 86400 秒的整数。')
  }
  if (values.stopAt !== null && (!Number.isSafeInteger(values.stopAt) || values.stopAt <= now)) {
    throw new Error('停止时间必须晚于当前时间，留空可取消时间限制。')
  }
}

export function sampleBody(form: { eventId: string, value: string | number, observedAt: string | number, context: string }, now: number) {
  const eventId = form.eventId.trim()
  const value = Number(form.value)
  const observedAt = form.observedAt === '' ? now : Number(form.observedAt)
  if (!eventId || eventId.length > 128) throw new Error('采集 ID 不能为空且最多 128 个字符。')
  if (!String(form.value).trim() || !Number.isFinite(value)) throw new Error('读数必须是有限数字。')
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0) throw new Error('采集时间须为正整数毫秒时间戳。')
  const body = { eventId, value, observedAt }
  if (!form.context.trim()) return body
  let context: unknown
  try {
    context = JSON.parse(form.context)
  } catch {
    throw new Error('上下文必须是有效的 JSON 对象。')
  }
  if (!context || typeof context !== 'object' || Array.isArray(context) || Object.keys(context).length > 32) {
    throw new Error('上下文必须是最多 32 项的扁平 JSON 对象。')
  }
  for (const [key, field] of Object.entries(context)) {
    if (!key.trim() || key.length > 64) throw new Error('上下文的键不能为空且最多 64 个字符。')
    if (!(typeof field === 'boolean' || Number.isFinite(field) || (typeof field === 'string' && field.length <= 256))) {
      throw new Error('上下文的值只允许布尔值、有限数字或不超过 256 个字符的字符串。')
    }
  }
  if (JSON.stringify(context).length > 4096) throw new Error('序列化后的上下文最多 4096 个字符。')
  return { ...body, context }
}
