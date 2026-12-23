import type { Task, TaskStatus, TaskSummary } from './types'

// 同助手续接也是 USER 任务，只有关联记录 ID 能与普通对话区分。
export function sourceLabel(task?: Pick<Task, 'sourceType' | 'sourceId'>) {
  if (task?.sourceType === 'USER' && task.sourceId) return '同助手续接'
  if (task?.sourceType === 'MONITOR') return '监控分析'
  if (task?.sourceType === 'HANDOFF') return '角色交接'
  return ''
}

export const taskLabel: Record<TaskStatus, string> = {
  QUEUED: '排队中', RUNNING: '执行中', INTERRUPTING: '正在中断',
  PENDING_REVIEW: '待人工核对', COMPLETED: '已完成', FAILED: '执行失败',
  INTERRUPTED: '已中断', CANCELLED: '已取消',
  WAITING_APPROVAL: '待审批', SAVING: '保存中',
}

export const queueReason: Record<string, string> = {
  RESTART_PAUSED: '服务重启后已暂停，可恢复排队或取消任务。',
  AGENT_BUSY: '助手正忙或有任务排在前面，请检查是否有暂停的队首任务。',
  GLOBAL_LIMIT: '执行名额已满，等待其他任务或模型验证结束。',
  AUTH_REQUIRED: '请检查账号状态并完成授权。',
  USAGE_LIMIT: '等待套餐额度恢复后，再验证模型。',
  MODEL_UNAVAILABLE: '请检查账号授权和模型验证状态。',
  WAITING_APPROVAL: '该助手有待审批的文件交付操作。',
  SAVING: '该助手正在保存文件。',
}

export interface TaskStatistics {
  total: number
  queued: number
  running: number
  interrupting: number
  pendingReview: number
  completed: number
  failed: number
  cancelled: number
  interrupted: number
  waitingApproval?: number
  saving?: number
}

// 列数来自全量统计，卡片仅来自本页。待审批与人工核对共用待处理列，决策流程独立。
export function taskLanes(items: TaskSummary[], stats: TaskStatistics) {
  const byStatus = (...values: TaskStatus[]) => items.filter(t => values.includes(t.status))
  return [
    { title: '执行与排队', color: '#5186ee',
      count: stats.queued + stats.running + stats.interrupting + (stats.saving ?? 0),
      items: byStatus('RUNNING', 'QUEUED', 'INTERRUPTING', 'SAVING') },
    { title: '待处理', color: '#eea12a',
      count: stats.pendingReview + (stats.waitingApproval ?? 0),
      items: byStatus('PENDING_REVIEW', 'WAITING_APPROVAL') },
    { title: '已结束', color: '#27a579',
      count: stats.completed + stats.failed + stats.cancelled + stats.interrupted,
      items: byStatus('COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED') },
  ]
}

// 领取任务与生成 turnId 之间存在启动窗口，此时不能追加或中断。
export function taskActions(task: Pick<Task, 'status' | 'turnId' | 'restartPaused' | 'sourceType'>, writable: boolean) {
  const running = task.status === 'RUNNING' && !!task.turnId
  const queued = task.status === 'QUEUED'
  const allowed = writable && task.status !== 'WAITING_APPROVAL' && task.status !== 'SAVING'
  return {
    interrupt: queued || running,
    steer: running && allowed,
    progress: allowed,
    // 重启后监控建议已经失效，用户可根据新读数重新发起分析。
    resume: queued && task.restartPaused && allowed && task.sourceType !== 'MONITOR',
    review: task.status === 'PENDING_REVIEW' && allowed,
  }
}

// 增量和 /result 均从正文开头算起，不能相互拼接。终态始终以已保存的结果为准。
export function taskOutput(status: TaskStatus, saved: string, stream?: string) {
  if (stream && (status === 'RUNNING' || status === 'INTERRUPTING') && stream.startsWith(saved)) return stream
  return saved
}

export interface TaskFilters {
  agentId: string
  conversationId: string
  status: TaskStatus[]
  keyword: string
  startDate: string
  endDate: string
}

// 列表和统计使用同一组条件，分页参数仅追加到列表请求。
export function taskQuery(filters: TaskFilters) {
  const query = new URLSearchParams()
  const { agentId, conversationId, status, keyword, startDate, endDate } = filters
  if (agentId) query.set('agentId', agentId)
  if (conversationId) query.set('conversationId', conversationId)
  for (const value of status) query.append('status', value)
  if (keyword.trim()) query.set('keyword', keyword)
  if (startDate) query.set('startTime', String(new Date(startDate + 'T00:00').getTime()))
  if (endDate) {
    // 结束时间为本地次日零点，不能按 UTC 解析或假设每天固定 24 小时。
    const end = new Date(endDate + 'T00:00')
    query.set('endTime', String(end.setDate(end.getDate() + 1)))
  }
  return query
}

export function duration(ms?: number | null) {
  if (ms == null) return '—'
  if (ms < 1000) return ms + ' 毫秒'
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return seconds + ' 秒'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes + ' 分 ' + seconds % 60 + ' 秒'
  return Math.floor(minutes / 60) + ' 小时 ' + minutes % 60 + ' 分'
}

export function taskTime(time: number) {
  return new Date(time).toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  })
}
