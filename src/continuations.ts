import { api } from './api'
import { integrityLabels } from './approvals'
import type { Checkpoint } from './checkpoints'
import { fileError } from './delivery'
import type { Delivery, DeliveryType, Task, TaskStatus } from './types'

const materials = {
  GOAL: ['goal', '任务目标'],
  PROGRESS: ['progress', '文字进度'],
  COMPLETED_STEPS: ['completedSteps', '已完成步骤'],
  PENDING_DECISIONS: ['pendingDecisions', '待决定事项'],
  NEXT_STEP: ['nextStep', '下一步'],
  ARTIFACT: ['artifact', '产物正文'],
} as const
export type Part = keyof typeof materials
export interface ContinuationDraft {
  instruction: string
  include: Part[]
  delivery: Delivery
}
interface Order {
  agentId: string
  sourceTaskId: string
  instruction: string
  artifactId: string | null
  deliveryType: DeliveryType
  fileName: string | null
  sha256: string
  createdAt: number
}
export interface ContinuationPreview extends Order {
  continuationId: string
  sourceTaskStatus: TaskStatus
  include: Part[]
  content: string
  sizeBytes: number
  impact: string
  expiresAt: number
}
export interface ContinuationItem extends Order {
  id: string
  targetConversationId: string
  targetTaskId: string
  targetTaskStatus: TaskStatus
  confirmedAt: number
}
export interface ContinuationPage { items: ContinuationItem[], page: number, pageSize: number, total: number }
export type Scope = { agentId: string, taskId: string }

// 步骤和文字进度可沿用同会话历史，文件只能取当前任务的已批准产物。
function sourceFile(cp: Checkpoint) {
  return cp.artifacts.find(a => a.agentId === cp.agentId && a.taskId === cp.taskId && a.approvalId)
}

export function continuationOptions(cp: Checkpoint) {
  const file = sourceFile(cp)
  return (Object.keys(materials) as Part[]).map(key => {
    const [field, label] = materials[key]
    const value = field === 'artifact' ? file && file.fileName + ' · ' + integrityLabels[file.integrity] : cp[field]
    return { key, label, value, disabled: field === 'artifact' && file?.integrity !== 'VERIFIED' }
  }).filter(({ value }) => Array.isArray(value) ? value.length : value?.trim())
}

export function continuationError(cp: Checkpoint, draft: ContinuationDraft) {
  const { instruction, include, delivery } = draft
  if (!instruction.trim()) return '请填写续接指令。'
  if (!include.length || new Set(include).size !== include.length) return '请至少选择一项材料，且不能重复。'
  const options = continuationOptions(cp)
  if (include.some(key => !options.some(o => o.key === key && !o.disabled))) return '部分材料已不可用，请重新选择。'
  // 文件正文不提前下载。这里只计算已知材料的长度，完整 JSON 由服务端核验。
  const data = Object.fromEntries(include.map(key => {
    const field = materials[key][0]
    return [field, field === 'artifact' ? '' : cp[field]]
  }))
  if (instruction.length + JSON.stringify(data).length > 32000) return '指令和所选材料合计不能超过 32000 个字符。'
  return fileError(delivery.deliveryType, delivery.fileName)
}

function path(taskId: string) {
  return '/api/tasks/' + encodeURIComponent(taskId)
}

// 用原始 JSON 字节校验，展示时才分项，避免转义、空白或换行变化导致误判。
async function verifyContent(item: ContinuationPreview, cp: Checkpoint) {
  const bytes = new TextEncoder().encode(item.content)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (bytes.length !== item.sizeBytes || Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') !== item.sha256) {
    throw new Error('材料字节数或摘要不一致，请重新预览。')
  }
  let content
  try {
    content = JSON.parse(item.content)
  } catch {
    throw new Error('无法解析续接材料，请重新预览。')
  }
  if (!content || Object.keys(content).length !== item.include.length) throw new Error('预览材料与选择不一致。')
  return item.include.map(key => {
    const [field, label] = materials[key]
    const value: string | string[] = content[field]
    if (field === 'artifact' ? typeof value !== 'string' || !value.trim()
      : JSON.stringify(value) !== JSON.stringify(cp[field])) throw new Error('来源进度已变化，请核对材料后重新预览。')
    return { key, label, value }
  })
}

export async function previewContinuation(task: Task, cp: Checkpoint, draft: ContinuationDraft) {
  if (task.agentId !== cp.agentId || task.id !== cp.taskId) throw new Error('进度与来源任务不一致。')
  const problem = continuationError(cp, draft)
  if (problem) throw new Error(problem)
  const { instruction, include, delivery } = draft
  const artifactId = include.includes('ARTIFACT') ? sourceFile(cp)?.id : undefined
  const item = await api<ContinuationPreview>(path(task.id) + '/continuation-preview', {
    agentId: task.agentId, method: 'POST', body: {
      instruction, include,
      ...(artifactId ? { artifactId } : {}),
      ...(delivery.deliveryType === 'TEXT' ? {} : { deliveryType: delivery.deliveryType, fileName: delivery.fileName }),
    },
  })
  if (!item.continuationId || item.agentId !== task.agentId || item.sourceTaskId !== task.id ||
    item.sourceTaskStatus !== task.status || item.instruction !== instruction || item.deliveryType !== delivery.deliveryType ||
    (item.fileName ?? '') !== delivery.fileName || (item.artifactId ?? undefined) !== artifactId ||
    JSON.stringify(item.include) !== JSON.stringify(include)) throw new Error('续接范围已变化，请重新核对。')
  return { item, parts: await verifyContent(item, cp) }
}

export async function confirmContinuation(item: ContinuationPreview) {
  if (!(item.expiresAt > Date.now())) throw new Error('预览已过期，请重新核对材料。')
  const record = await api<ContinuationItem>(path(item.sourceTaskId) + '/continuations', {
    agentId: item.agentId, method: 'POST', body: { continuationId: item.continuationId },
  })
  if (record.id !== item.continuationId || record.agentId !== item.agentId || record.sourceTaskId !== item.sourceTaskId ||
    !record.targetConversationId || !record.targetTaskId || record.sha256 !== item.sha256) throw new Error('续接结果待核对。')
  return record
}

// 续接没有独立详情接口。按 ID 跨页定位来源或核对不确定的提交，始终只读。
export async function listContinuations(scope: Scope, page: number, findId = '', current = () => true) {
  let result: ContinuationPage
  do {
    result = await api<ContinuationPage>(path(scope.taskId) + '/continuations?page=' + page + '&pageSize=20', {
      agentId: scope.agentId,
    })
    if (result.items.some(item => item.agentId !== scope.agentId ||
      (item.sourceTaskId !== scope.taskId && item.targetTaskId !== scope.taskId))) throw new Error('续接记录与所选任务不一致。')
    if (!findId || result.items.some(item => item.id === findId)) break
    page++
  } while (current() && result.items.length && result.page * result.pageSize < result.total)
  return result
}
