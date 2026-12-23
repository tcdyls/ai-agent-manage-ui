import { api } from './api'
import type { ArtifactInfo } from './approvals'
import type { Task } from './types'

export interface CheckpointDraft {
  completedSteps: string[]
  pendingDecisions: string[]
  nextStep: string
}

export interface Checkpoint extends CheckpointDraft {
  agentId: string
  taskId: string
  goal: string
  progress: string
  artifacts: ArtifactInfo[]
  errorCode: string | null
  checkpointTaskId: string | null
  updatedAt: number | null
}

// 同角色续接独立于恢复排队和跨角色交接。已归档会话也可作为来源。
export function canContinue(task: Pick<Task, 'status' | 'sourceType'>) {
  return task.sourceType !== 'MONITOR' && ['COMPLETED', 'FAILED', 'INTERRUPTED'].includes(task.status)
}

// 三项始终一起提交。空记录能阻止旧步骤再次出现，不能把空值省略。
export function checkpointDraft(source?: CheckpointDraft): CheckpointDraft {
  return {
    completedSteps: source?.completedSteps.slice() ?? [],
    pendingDecisions: source?.pendingDecisions.slice() ?? [],
    nextStep: source?.nextStep ?? '',
  }
}

export function checkpointError(draft: CheckpointDraft) {
  for (const list of [draft.completedSteps, draft.pendingDecisions]) {
    if (list.length > 20) return '每组最多 20 项。'
    if (list.some(item => !item.trim() || item.length > 500)) return '请填写或移除空白项，每项最多 500 个字符。'
  }
  return draft.nextStep.length > 2000 ? '下一步最多 2000 个字符。' : ''
}

export function sameSteps(a: CheckpointDraft, b: CheckpointDraft) {
  return a.nextStep === b.nextStep && a.completedSteps.length === b.completedSteps.length &&
    a.pendingDecisions.length === b.pendingDecisions.length &&
    a.completedSteps.every((item, i) => item === b.completedSteps[i]) &&
    a.pendingDecisions.every((item, i) => item === b.pendingDecisions[i])
}

function endpoint(taskId: string) {
  return '/api/tasks/' + encodeURIComponent(taskId) + '/checkpoint'
}

export async function getCheckpoint(agentId: string, taskId: string) {
  const data = await api<Checkpoint>(endpoint(taskId), { agentId })
  if (data.agentId !== agentId || data.taskId !== taskId ||
      data.artifacts.some(file => file.agentId !== agentId || file.taskId !== taskId)) {
    throw new Error('进度或产物与当前任务归属不一致，请刷新后核对。')
  }
  return data
}

export function saveCheckpoint(agentId: string, taskId: string, draft: CheckpointDraft) {
  const problem = checkpointError(draft)
  if (problem) throw new Error(problem)
  return api<Checkpoint>(endpoint(taskId), { method: 'PUT', agentId, body: checkpointDraft(draft) })
}
