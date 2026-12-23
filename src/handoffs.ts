import { api } from './api'
import { fileError } from './delivery'
import type { Agent, Delivery, DeliveryType, Task, TaskStatus } from './types'

export type HandoffScope = { agentId: string, taskId: string }
export const materialLabels = { SUMMARY: '指定摘要', ARTIFACT: '已批准产物' }
export interface HandoffDraft {
  targetAgentId: string
  instruction: string
  handoffType: keyof typeof materialLabels
  summary: string
  delivery: Delivery
}
interface Order {
  handoffType: HandoffDraft['handoffType']
  deliveryType: DeliveryType
  fileName: string | null
}
interface Material {
  instruction: string
  artifactId: string | null
  content: string
  sha256: string
}
export interface HandoffPreview extends Order, Material {
  handoffId: string
  sourceAgentId: string
  sourceTaskId: string
  targetAgentId: string
  impact: string
  sizeBytes: number
  createdAt: number
  expiresAt: number
}

// 任一方删除后，另一方仍可读已确认的材料，但不能再跳转到已删除的资源。
export interface HandoffItem extends Order {
  id: string
  sourceAgentId: string | null
  sourceTaskId: string | null
  targetAgentId: string | null
  targetConversationId: string | null
  targetTaskId: string | null
  targetTaskStatus: TaskStatus | null
  createdAt: number
  confirmedAt: number
}
export interface HandoffDetail extends HandoffItem, Material {}
export interface HandoffPage { items: HandoffItem[], total: number, page: number, pageSize: number }

export function handoffError(task: Task, draft: HandoffDraft, agents: Pick<Agent, 'id' | 'enabled'>[]) {
  if (task.status !== 'COMPLETED') return '仅已完成的任务可以交接。'
  if (!agents.some(a => a.id === task.agentId && a.enabled)) return '请先启用来源智能体。'
  if (!draft.targetAgentId || draft.targetAgentId === task.agentId ||
    !agents.some(a => a.id === draft.targetAgentId && a.enabled)) return '请选择另一位已启用的智能体。'
  if (!draft.instruction.trim()) return '请填写交接指令。'
  if (draft.handoffType === 'SUMMARY') {
    if (!draft.summary.trim()) return '请填写要交接的摘要。'
    if (draft.summary.length + draft.instruction.length > 32000) return '指令与摘要合计不能超过 32000 个字符。'
  } else if (!task.artifactId) return '此任务没有可交接的已批准产物。'
  return fileError(draft.delivery.deliveryType, draft.delivery.fileName)
}

export async function previewHandoff(task: Task, draft: HandoffDraft) {
  const { targetAgentId, instruction, handoffType, summary, delivery } = draft
  // 不透传源任务或草稿。只交接用户选中的材料，产物由后端按源任务核验。
  const body = {
    targetAgentId, instruction, handoffType,
    ...(handoffType === 'SUMMARY' ? { summary } : { artifactId: task.artifactId }),
    ...(delivery.deliveryType === 'TEXT' ? {} : { deliveryType: delivery.deliveryType, fileName: delivery.fileName }),
  }
  const item = await api<HandoffPreview>('/api/tasks/' + encodeURIComponent(task.id) + '/handoff-preview', {
    method: 'POST', agentId: task.agentId, body,
  })
  if (!item.handoffId || item.sourceAgentId !== task.agentId || item.sourceTaskId !== task.id ||
    item.targetAgentId !== targetAgentId || item.handoffType !== handoffType || item.instruction !== instruction ||
    item.deliveryType !== delivery.deliveryType || (item.fileName ?? '') !== delivery.fileName ||
    (handoffType === 'SUMMARY' ? item.content !== summary || !!item.artifactId : item.artifactId !== task.artifactId)) {
    throw new Error('预览与所选交接范围不一致，请重新核对。')
  }
  return item
}

export async function confirmHandoff(preview: HandoffPreview) {
  if (!(preview.expiresAt > Date.now())) throw new Error('预览已过期，请重新预览。')
  const result = await api<HandoffDetail>('/api/tasks/' + encodeURIComponent(preview.sourceTaskId) + '/handoffs', {
    agentId: preview.sourceAgentId, method: 'POST', body: { handoffId: preview.handoffId },
  })
  if (result.id !== preview.handoffId || result.sourceTaskId !== preview.sourceTaskId ||
    result.sourceAgentId !== preview.sourceAgentId || result.targetAgentId !== preview.targetAgentId ||
    !result.targetTaskId || !result.targetConversationId) throw new Error('未能核对交接结果。')
  return result
}

export async function getHandoff(agentId: string, id: string) {
  const detail = await api<HandoffDetail>('/api/handoffs/' + encodeURIComponent(id), { agentId })
  if (detail.id !== id || (agentId !== detail.sourceAgentId && agentId !== detail.targetAgentId)) {
    throw new Error('交接记录与所选智能体不一致。')
  }
  return detail
}

export function listHandoffs(page: number, source: string, target: string, scope?: HandoffScope) {
  const query = new URLSearchParams({ page: String(page), pageSize: '20' })
  if (scope) {
    return api<HandoffPage>('/api/tasks/' + encodeURIComponent(scope.taskId) + '/handoffs?' + query, {
      agentId: scope.agentId,
    })
  }
  if (source) query.set('sourceAgentId', source)
  if (target) query.set('targetAgentId', target)
  return api<HandoffPage>('/api/handoffs?' + query)
}
