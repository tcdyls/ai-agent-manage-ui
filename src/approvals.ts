import { fileError } from './delivery'
import type { DeliveryType, Operation, Task, TaskStatus } from './types'

export const approvalLabels = {
  PENDING: '待审批', APPROVED: '已批准', REJECTED: '已拒绝', SUPERSEDED: '已替换', CANCELLED: '已取消',
}
export type ApprovalStatus = keyof typeof approvalLabels
export type ApprovalCounts = Record<'total' | Lowercase<ApprovalStatus>, number>
export const operationLabels: Record<string, string> = {
  REQUEST: '提交申请', REVISE: '旧版失效', APPROVE: '批准保存', REJECT: '拒绝保存',
  CANCEL: '取消任务', SAVE: '保存文件', RECOVER: '重启核验',
}

interface FileInfo {
  id: string
  agentId: string
  taskId: string
  conversationId: string
  fileName: string
  sizeBytes: number
  sha256: string
  createdAt: number
}

export interface ApprovalItem extends FileInfo {
  version: number
  status: ApprovalStatus
  taskStatus: TaskStatus
  deliveryType: Exclude<DeliveryType, 'TEXT'>
  decidedAt: number | null
}
export interface Approval extends ApprovalItem {
  content: string
  relativePath: string
  action: string
  impact: string
  verification: string
  errorCode: string | null
  artifactId: string | null
  operations: Operation[]
}
export type Revision = Pick<Approval, 'deliveryType' | 'fileName' | 'content'>

export const integrityLabels = {
  VERIFIED: '完整性已核验',
  MISSING: '文件已移走或丢失',
  MODIFIED: '文件大小或摘要已变更',
  UNAVAILABLE: '文件无法读取，请检查路径、类型和权限',
}
export interface ArtifactInfo extends FileInfo {
  approvalId: string
  relativePath: string
  integrity: keyof typeof integrityLabels
}

export function approvalQuery(agentId: string, taskId: string, status: ApprovalStatus | '', page: number) {
  const query = new URLSearchParams()
  if (agentId) query.set('agentId', agentId)
  if (taskId.trim()) query.set('taskId', taskId.trim())
  // 各页签显示同一助手与任务的全量计数，不按当前状态或页码截断。
  const counts = '/api/approvals/statistics' + (query.size ? '?' + query : '')
  if (status) query.set('status', status)
  query.set('page', String(page))
  query.set('pageSize', '20')
  return { counts, list: '/api/approvals?' + query }
}

// 旧审批也会显示任务的当前状态。只有申请和任务同时指向所看版本才允许决策。
export function canDecide(item: Approval, task: Task) {
  return item.status === 'PENDING' && item.taskStatus === 'WAITING_APPROVAL' &&
    task.status === 'WAITING_APPROVAL' && item.action === 'SAVE_TEXT_FILE' &&
    task.agentId === item.agentId && task.id === item.taskId && task.conversationId === item.conversationId &&
    task.approvalId === item.id && Number.isInteger(item.version) && item.version > 0
}

export function samePreview(a: Approval, b: Approval) {
  return a.agentId === b.agentId && a.taskId === b.taskId && a.id === b.id && a.version === b.version &&
    a.relativePath === b.relativePath && a.fileName === b.fileName && a.deliveryType === b.deliveryType &&
    a.sha256 === b.sha256 && a.sizeBytes === b.sizeBytes && a.content === b.content
}

export function revisionError(current: Approval, fields: Revision) {
  const problem = fileError(fields.deliveryType, fields.fileName)
  if (problem) return problem
  if (fields.content !== current.content) {
    if (!fields.content.trim()) return '正文不能为空。'
    if (fields.content.length > 32000) return '新正文不能超过 32000 个字符。'
  } else if (current.fileName === fields.fileName && current.deliveryType === fields.deliveryType) {
    return '修改文件名、格式或正文后可生成新版本。'
  }
  return ''
}

export function revisionBody(current: Approval, fields: Revision) {
  // 仅改文件名时省略正文，避免文本控件的换行规范化改变实际保存的字节。
  return {
    version: current.version, deliveryType: fields.deliveryType, fileName: fields.fileName,
    ...(current.content !== fields.content ? { content: fields.content } : {}),
  }
}

export function approvalOutcome(item: Approval) {
  if (item.status === 'SUPERSEDED') return '这个版本已被替换，请查看新版申请。'
  if (item.status === 'REJECTED') return '已拒绝保存，模型原文仍保留在会话中。'
  if (item.status === 'CANCELLED') return '任务已取消，申请已关闭。'
  if (item.status === 'PENDING') return '只有批准后才会保存文件。'
  switch (item.taskStatus) {
    case 'SAVING': return '正在保存和核验文件，请等待结果。'
    case 'COMPLETED': return item.artifactId ? '已保存，当前文件状态见下方核验结果。' : '暂未取得产物记录，请刷新。'
    case 'PENDING_REVIEW': return '文件可能已经写入，请核对本机文件，再到任务详情标记中断。'
    case 'INTERRUPTED': return '交付已中断，没有可下载的产物。'
    case 'FAILED': {
      const errors: Record<string, string> = {
        FILE_EXISTS: '目标文件已存在，未覆盖。', UNSAFE_PATH: '目标路径不安全。', WRITE_FAILED: '文件写入失败。',
      }
      return errors[item.errorCode ?? ''] || '文件保存失败。'
    }
    default: return '已批准，请刷新查看保存结果。'
  }
}

export function sameArtifact(a: ArtifactInfo, b: ArtifactInfo) {
  return a.id === b.id && a.agentId === b.agentId && a.taskId === b.taskId && a.approvalId === b.approvalId &&
    a.conversationId === b.conversationId && a.fileName === b.fileName && a.sha256 === b.sha256 && a.sizeBytes === b.sizeBytes
}
