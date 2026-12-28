import { api } from './api'
import { getSteps, type Step } from './operations'
import { skillRevisionFor, store } from './store'
import type { SkillScope } from './skills'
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

// P7 无项目的文本任务也可申请执行。列表快照没有审批类型，不能据此断言脚本正在运行。
export function taskStatusText(task: Pick<Task, 'projectId' | 'deliveryType' | 'status'>, skills = false) {
  if (skills && task.status === 'SAVING' && task.deliveryType === 'TEXT') return '保存或执行中'
  return task.status === 'SAVING' && task.projectId && task.deliveryType === 'TEXT' ? '执行中' : taskLabel[task.status]
}

export const usageLabels = {
  UNRECORDED: '未记录', NOT_APPLICABLE: '不适用', OFF: '已关闭', PENDING: '待加载',
  NO_MATCH: '无匹配', LOADED: '已加载', FAILED: '加载失败',
}

export const skillFailures: Record<string, string> = {
  SKILL_UNAVAILABLE: '指定技能不可用，请核对来源及启停设置。',
  SKILL_SELECTION_CHANGED: '指定技能发生变化，请核对后在新任务中重新选择。',
  SKILL_LIMIT_EXCEEDED: '加载内容超过限制，请减少技能或引用。',
  SKILL_MATCH_FAILED: '自动匹配未能完成，请手动选择技能后另发任务。',
  SKILL_SNAPSHOT_MISSING: '原技能快照不可用，请另发新任务。',
  SKILL_FILE_NOT_FOUND: '技能文件已不存在，请检查原目录和版本。',
  SKILL_WRITE_UNCERTAIN: '技能写入结果不确定，请先核对本机原件，避免重复写入。',
  SKILL_EXECUTION_UNCERTAIN: '脚本执行结果不确定，请先核对，避免重复运行。',
}

// 人工核对只关闭任务，不能替代脚本运行或原文件写回的核验。
export function unverifiedSkill(code: string | null | undefined, steps: Pick<Step, 'kind' | 'status'>[]) {
  return code === 'SKILL_EXECUTION_UNCERTAIN' || code === 'SKILL_WRITE_UNCERTAIN' ||
    steps.some(step => (step.kind === 'SKILL_CHANGE' || step.kind === 'SKILL_SCRIPT') &&
      ['PENDING_REVIEW', 'PENDING', 'RUNNING'].includes(step.status))
}

export interface TaskSkillUsage {
  agentId: string
  taskId: string
  mode: 'AUTO' | 'EXPLICIT' | 'OFF' | null
  state: keyof typeof usageLabels
  errorCode: string | null
  frozenAt: number | null
  items: {
    skillId: string, scope: SkillScope, name: string, submittedVersion: number | null, version: number | null
    trigger: 'AUTO' | 'PICKER' | 'MENTION' | 'BOTH', round: number, status: 'LOADED' | 'FAILED'
    loadedAt: number | null, errorCode: string | null, references: string[], sourceAvailable: boolean
    approvalIds: string[], executionIds: string[]
  }[]
}

// 只读任务的真实加载记录，历史技能被改名或删除后也不查询当前目录来补全。
export async function getTaskSkills(agentId: string, taskId: string) {
  const data = await api<TaskSkillUsage>('/api/tasks/' + encodeURIComponent(taskId) + '/skills', { agentId })
  if (data.taskId !== taskId || data.agentId !== agentId || !Array.isArray(data.items) || !Object.hasOwn(usageLabels, data.state)) {
    throw new Error('技能使用记录与任务不一致，请重新读取。')
  }
  return data
}

// 入队后同时读取三份记录。仅同一轮打开的详情抽屉复用在途请求，后续刷新始终重新读取。
function newTaskReads(agentId: string, id: string) {
  const { taskSkillRevision, operationRevision } = store
  const skillRevision = skillRevisionFor(agentId)
  const task = api<Task>('/api/tasks/' + encodeURIComponent(id), { agentId })
  const skills = getTaskSkills(agentId, id)
  const steps = getSteps(agentId, id)
  return {
    agentId, id, task,
    // 等待任务详情期间可能已收到 SSE。子组件实际挂载时再判断能否复用各自的首轮请求。
    get skills() {
      return taskSkillRevision === store.taskSkillRevision && skillRevision === skillRevisionFor(agentId) ? skills : undefined
    },
    get steps() { return operationRevision === store.operationRevision ? steps : undefined },
  }
}
let incoming: ReturnType<typeof newTaskReads> | undefined
export function inspectNewTask(task: Pick<Task, 'agentId' | 'id'>) {
  const reads = newTaskReads(task.agentId, task.id)
  incoming = reads
  // 窄屏和专注布局的抽屉可能未展开。独立查询失败不会误报为发送失败。
  void Promise.allSettled([reads.task, reads.skills, reads.steps]).then(() => {
    if (incoming === reads) incoming = undefined
  })
}
export function takeNewTask(agentId: string, taskId: string) {
  if (incoming?.agentId !== agentId || incoming.id !== taskId) return
  const reads = incoming
  incoming = undefined
  return reads
}

export const queueReason: Record<string, string> = {
  RESTART_PAUSED: '服务重启后已暂停，可恢复排队或取消任务。',
  AGENT_BUSY: '助手正忙或有任务排在前面，请检查是否有暂停的队首任务。',
  GLOBAL_LIMIT: '执行名额已满，等待其他任务或模型验证结束。',
  AUTH_REQUIRED: '请检查账号状态并完成授权。',
  USAGE_LIMIT: '等待套餐额度恢复后，再验证模型。',
  MODEL_UNAVAILABLE: '请检查账号授权和模型验证状态。',
  WAITING_APPROVAL: '该助手有待审批的操作。',
  SAVING: '该助手正在执行已批准的操作。',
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
