import { api, ApiError } from './api'
import type { Advice } from './monitor'
import type { Task } from './types'

export const adoptionChoices = { ADOPTED: '采纳', PARTIALLY_ADOPTED: '部分采纳', NOT_ADOPTED: '未采纳' }
export const experienceStates = { DRAFT: '草稿', CONFIRMED: '已确认' }
export interface ExperienceDraft {
  adoption: keyof typeof adoptionChoices
  actualResult: string
  conclusion: string
}
export interface Experience extends ExperienceDraft {
  id: string
  agentId: string
  sourceTaskId: string
  adviceId: string | null
  status: keyof typeof experienceStates
  version: number
  createdAt: number
  updatedAt: number
  confirmedAt: number | null
}
export interface ExperiencePage {
  items: Experience[]
  page: number
  pageSize: number
  total: number
}

// 过期可能发生在生成前，也可能发生在生成后。只有校验成功的建议才保留完整正文。
export function adviceCanBeRecorded(advice: Advice) {
  return !!advice.taskId && (advice.status === 'VALID' || advice.status === 'EXPIRED') && advice.errorCode === null
    && [advice.summary, advice.recommendation, advice.reason, advice.alternative].every(field => !!field?.trim())
}

export function sourceProblem(task: Task, advice?: Advice) {
  if (task.status !== 'COMPLETED') return '只有已完成的任务可以记录经验。'
  if (task.sourceType !== 'MONITOR') return ''
  if (!advice) return '来源建议或监控规则已不可用。既有经验仍可查看和删除。'
  if (advice.agentId !== task.agentId || advice.taskId !== task.id || advice.id !== task.sourceId) {
    return '建议与来源任务不匹配，请刷新后核对。'
  }
  return adviceCanBeRecorded(advice) ? '' : '该建议未通过校验或在生成前已失效，不能记录经验。'
}

// 确认草稿不改变版本，删除后重建也可能再次出现第 1 版。
export function sameExperience(a?: Experience, b?: Experience) {
  return a?.id === b?.id && a?.version === b?.version && a?.status === b?.status
}

function versionOf(item: Experience) {
  if (!item.id || !Number.isSafeInteger(item.version) || item.version <= 0) {
    throw new Error('经验标识或版本异常，请刷新后核对。')
  }
  return { experienceId: item.id, version: item.version }
}

export function draftBody(form: ExperienceDraft, base?: Experience) {
  const { adoption, actualResult, conclusion } = form
  if (!Object.hasOwn(adoptionChoices, adoption)) throw new Error('请选择采纳情况。')
  if (![actualResult, conclusion].every(text => text.trim() && text.length <= 1000)) {
    throw new Error('实际结果和结论都要填写，每项最多 1000 个字符。')
  }
  return { ...(base && versionOf(base)), adoption, actualResult: actualResult.trim(), conclusion: conclusion.trim() }
}

export function listExperiences(agentId: string, status: Experience['status'] | '', page: number) {
  const query = new URLSearchParams()
  if (status) query.set('status', status)
  query.set('page', String(page))
  query.set('pageSize', '20')
  return api<ExperiencePage>('/api/agents/' + encodeURIComponent(agentId) + '/experiences?' + query)
}

function endpoint(taskId: string) {
  return '/api/tasks/' + encodeURIComponent(taskId) + '/experience'
}

export async function getExperience(agentId: string, taskId: string) {
  try {
    const item = await api<Experience>(endpoint(taskId), { agentId })
    if (item.agentId !== agentId || item.sourceTaskId !== taskId) throw new Error('经验与任务归属不一致。')
    return item
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404 && cause.code === 'EXPERIENCE_NOT_FOUND') return undefined
    throw cause
  }
}

export async function experienceDetail(agentId: string, taskId: string) {
  const [task, item] = await Promise.all([
    api<Task>('/api/tasks/' + encodeURIComponent(taskId), { agentId }),
    getExperience(agentId, taskId),
  ])
  if (task.id !== taskId || task.agentId !== agentId) throw new Error('任务与智能体归属不一致。')
  let advice: Advice | undefined
  if (task.sourceType === 'MONITOR' && task.sourceId) {
    try {
      advice = await api<Advice>('/api/monitor-advices/' + encodeURIComponent(task.sourceId), { agentId })
    } catch (cause) {
      // 删除规则会隐藏建议，已记录的经验仍要允许查看与清理。
      if (!(cause instanceof ApiError && cause.status === 404 && cause.code === 'MONITOR_ADVICE_NOT_FOUND')) throw cause
    }
  }
  return { task, item, advice, problem: sourceProblem(task, advice) }
}

export function saveExperience(agentId: string, taskId: string, draft: ExperienceDraft, base?: Experience) {
  return api<Experience>(endpoint(taskId), { method: 'PUT', agentId, body: draftBody(draft, base) })
}

export function confirmExperience(item: Experience) {
  return api<Experience>(endpoint(item.sourceTaskId) + '/confirm', {
    method: 'POST', agentId: item.agentId, body: versionOf(item),
  })
}

export async function deleteExperience(item: Experience) {
  // 删除接口不接收版本。用户确认后再核对一次，避免误删另一个窗口重建的记录。
  const current = await getExperience(item.agentId, item.sourceTaskId)
  if (!sameExperience(current, item)) throw new Error('经验已变化或已删除，请重新核对。')
  await api<void>(endpoint(item.sourceTaskId), { method: 'DELETE', agentId: item.agentId })
}
