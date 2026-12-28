import { api } from './api'
import type { ApprovalItem } from './approvals'
import type { Task } from './types'

export interface Step {
  taskId: string
  stepNo: number
  approvalId: string
  kind: string
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'PENDING_REVIEW' | 'REJECTED' | 'CANCELLED'
  autoContinue: boolean
  continued: boolean
  summary: string | null
  errorCode: string | null
  createdAt: number
  finishedAt: number | null
  executionId: string | null
}

export interface FileChange {
  approvalId: string
  position: number
  path: string
  beforeSha256: string | null
  afterSha256: string | null
  status: 'PENDING' | 'WRITING' | 'APPLIED' | 'FAILED' | 'SKIPPED' | 'PENDING_REVIEW'
  errorCode: string | null
  updatedAt: number
}

export const stepLabels: Record<Step['status'], string> = {
  PENDING: '待审批', RUNNING: '执行中', COMPLETED: '已完成', FAILED: '执行失败',
  PENDING_REVIEW: '待核对', REJECTED: '已拒绝', CANCELLED: '已取消',
}

function taskPath(id: string) {
  return '/api/tasks/' + encodeURIComponent(id)
}

export async function getSteps(agentId: string, taskId: string) {
  const steps = await api<Step[]>(taskPath(taskId) + '/operations', { agentId })
  if (steps.some(step => step.taskId !== taskId)) throw new Error('步骤与任务不匹配，请刷新。')
  return steps
}

export function getChanges(agentId: string, taskId: string) {
  return api<FileChange[]>(taskPath(taskId) + '/changes', { agentId })
}

// 只消费最新且尚未继续的模型操作。手工任务没有原模型，不能借此触发推理。
export function continuable(task: Task, steps: Step[]) {
  const step = steps.at(-1)
  if (!step || !task.model || task.deliveryType !== 'TEXT' || !step.approvalId ||
      step.taskId !== task.id || step.continued ||
      step.approvalId !== task.approvalId || task.status !== step.status) return false
  // 脚本可在无项目会话运行。失败脚本与技能变更都不能消费“继续”或借此重跑。
  if (step.kind === 'SKILL_SCRIPT') {
    return !!step.executionId && step.status === 'COMPLETED' && !step.errorCode && !task.errorCode && task.sourceType !== 'MONITOR'
  }
  if (!task.projectId || !['PROJECT_FILE', 'PROJECT_FILE_BATCH', 'PROJECT_COMMAND'].includes(step.kind)) return false
  return step.status === 'COMPLETED' ||
    (step.status === 'FAILED' && step.kind === 'PROJECT_COMMAND' && step.errorCode === 'COMMAND_FAILED' && !!step.executionId)
}

// 继续可能消耗用量。用户打开确认后，另一窗口可能已继续并产生了下一份审批。
export function sameContinuation(original: Task, selected: Step, task: Task, steps: Step[], approval: ApprovalItem) {
  const current = steps.at(-1)
  return !!current && continuable(task, steps) && original.id === task.id && original.agentId === task.agentId &&
    original.conversationId === task.conversationId && original.projectId === task.projectId &&
    original.model === task.model && original.reasoningEffort === task.reasoningEffort &&
    selected.taskId === task.id && selected.stepNo === current.stepNo && selected.approvalId === current.approvalId &&
    selected.kind === current.kind && selected.status === current.status && selected.executionId === current.executionId &&
    approval.id === current.approvalId && approval.deliveryType === current.kind &&
    (current.kind === 'SKILL_SCRIPT' ? Number.isInteger(approval.version) && approval.version > 0 : approval.version === current.stepNo) &&
    approval.status === 'APPROVED' && approval.taskId === task.id && approval.agentId === task.agentId &&
    approval.conversationId === task.conversationId
}

export function continueTask(agentId: string, taskId: string, approvalId: string) {
  return api<Task>(taskPath(taskId) + '/continue', { method: 'POST', agentId, body: { approvalId } })
}
