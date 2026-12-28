import { allowedCommand } from './commands'
import { deliveryLabels, fileError } from './delivery'
import type { Step } from './operations'
import { isSkillApproval, skillOutcome, validSkillScope, type SkillApproval } from './skillApprovals'
import type { DeliveryType, Operation, Task, TaskStatus } from './types'

export const approvalLabels = {
  PENDING: '待审批', APPROVED: '已批准', REJECTED: '已拒绝', SUPERSEDED: '已替换', CANCELLED: '已取消',
}
export type ApprovalStatus = keyof typeof approvalLabels
export type ApprovalCounts = Record<'total' | Lowercase<ApprovalStatus>, number>
export const operationLabels: Record<string, string> = {
  REQUEST: '提交申请', REVISE: '旧版失效', APPROVE: '批准申请', REJECT: '拒绝申请',
  CANCEL: '取消任务', SAVE: '保存文件', RECOVER: '重启核验',
  PROJECT_FILE: '变更项目文件', PROJECT_FILE_BATCH: '批量变更项目文件', PROJECT_COMMAND: '执行项目命令',
  SKILL_CHANGE: '变更专属技能', SKILL_SCRIPT: '运行技能脚本',
}
export const approvalTypes = {
  TEXT_FILE: deliveryLabels.TEXT_FILE, MARKDOWN_FILE: deliveryLabels.MARKDOWN_FILE,
  PROJECT_FILE: '项目文件', PROJECT_FILE_BATCH: '批量文件变更', PROJECT_COMMAND: '项目命令',
  SKILL_CHANGE: '专属技能变更', SKILL_SCRIPT: '技能脚本执行',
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

type PlatformType = Exclude<DeliveryType, 'TEXT'>
type ProjectType = 'PROJECT_FILE' | 'PROJECT_FILE_BATCH' | 'PROJECT_COMMAND'

export interface ApprovalItem extends FileInfo {
  version: number
  status: ApprovalStatus
  taskStatus: TaskStatus
  deliveryType: keyof typeof approvalTypes
  decidedAt: number | null
}
export interface ApprovalDetail extends ApprovalItem {
  action: string
  impact: string
  verification: string
  errorCode: string | null
  artifactId: string | null
  operations: Operation[]
}
export interface PlatformApproval extends ApprovalDetail {
  deliveryType: PlatformType
  content: string
  relativePath: string
  projectOperation?: null
  executionResult?: null
}
interface ProjectChange {
  path: string
  before: string | null
  after: string
  diff: string
  sha256: string | null
  addedLines?: number
  removedLines?: number
  newDirectories?: string[]
}
interface ProjectCommand {
  projectId?: string
  projectRoot: string
  cwd: string
  executable: string
  command: string[]
  sha256: string
  indexSha256: string | null
  git?: {
    branch: string
    head: string | null
    files: string[]
    fileHashes: Record<string, string>
    stagedDiff: string | null
    author: string | null
    agentId: string
  } | null
}
export interface ProjectApproval extends ApprovalDetail {
  deliveryType: ProjectType
  content: null
  relativePath: string | null
  projectOperation: {
    projectId: string
    action: ProjectType
    reason: string
    impact: string
    verification: string
    change: ProjectChange | null
    changes?: ProjectChange[] | null
    fileCount?: number
    command: ProjectCommand | null
  }
  executionResult: {
    exitCode: number
    timedOut: boolean
    output: string
    durationMs: number
    truncated: boolean
    artifactDirectory?: string | null
  } | null
}
export type Approval = PlatformApproval | ProjectApproval | SkillApproval
export type Revision = Pick<PlatformApproval, 'deliveryType' | 'fileName' | 'content'>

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

export function approvalQuery(agentId: string, taskId: string, status: ApprovalStatus | '', page: number, type: ApprovalItem['deliveryType'] | '' = '') {
  const query = new URLSearchParams()
  if (agentId) query.set('agentId', agentId)
  if (taskId.trim()) query.set('taskId', taskId.trim())
  if (type) query.set('deliveryType', type)
  // 各页签显示同一助手与任务的全量计数，不按当前状态或页码截断。
  const counts = '/api/approvals/statistics' + (query.size ? '?' + query : '')
  if (status) query.set('status', status)
  query.set('page', String(page))
  query.set('pageSize', '20')
  return { counts, list: '/api/approvals?' + query }
}

// 项目任务本身仍为 TEXT。审批类型来自申请，不能按任务或摘要猜测操作。
export function isProjectApproval(item: Approval): item is ProjectApproval {
  return item.deliveryType === 'PROJECT_FILE' || item.deliveryType === 'PROJECT_FILE_BATCH' || item.deliveryType === 'PROJECT_COMMAND'
}

export function isPlatformApproval(item: Approval): item is PlatformApproval {
  return item.deliveryType === 'TEXT_FILE' || item.deliveryType === 'MARKDOWN_FILE'
}

function validChange(change: ProjectChange | null) {
  // 空文件仍有摘要，只有新增文件的原文和摘要才都为空。
  return !!change?.path && typeof change.after === 'string' && typeof change.diff === 'string' &&
    (change.before === null ? change.sha256 === null : typeof change.before === 'string' && !!change.sha256)
}

function matchesScope(item: Approval, task: Task, p6: boolean, p7: boolean) {
  if (isSkillApproval(item)) return p7 && task.deliveryType === 'TEXT' && task.sourceType !== 'MONITOR' && validSkillScope(item)
  if (('skillChange' in item && item.skillChange) || ('skillScript' in item && item.skillScript)) return false
  if (!isProjectApproval(item)) return isPlatformApproval(item) && item.action === 'SAVE_TEXT_FILE' && !item.projectOperation
  const op = item.projectOperation
  if (!op?.projectId || op.projectId !== task.projectId || task.deliveryType !== 'TEXT' ||
    item.action !== item.deliveryType || op.action !== item.deliveryType || item.content !== null || item.artifactId) return false
  if (op.action === 'PROJECT_FILE') {
    return !op.command && !op.changes && (op.fileCount == null || op.fileCount === 1) && validChange(op.change)
  }
  if (op.action === 'PROJECT_FILE_BATCH') {
    const files = op.changes
    if (!p6 || op.command || op.change || !Array.isArray(files) || files.length !== op.fileCount ||
      !files.length || files.length > 20 || !files.every(validChange)) return false
    const utf8 = new TextEncoder()
    return files.reduce((sum, file) => sum + utf8.encode(file.after).byteLength, 0) <= 1024 * 1024
  }
  const command = op.command
  if (op.change || op.changes || !command || (command.projectId && command.projectId !== op.projectId)) return false
  const args = command.command
  // 保留参数边界，不解析列表中的命令摘要，不提供拼接或自定义参数入口。
  if (!Array.isArray(args) || !args.every(arg => typeof arg === 'string')) return false
  if (!p6) return (args.length === 2 && (args[0] === 'java' || args[0] === 'git') && args[1] === '--version') ||
    (args.length === 3 && args[0] === 'git' && args[1] === 'ls-files' && args[2] === '--cached')
  if (!allowedCommand(args)) return false
  const git = command.git
  if (git && (args[0] !== 'git' || git.agentId !== item.agentId)) return false
  if (args[0] !== 'git' || !['add', 'restore', 'commit'].includes(args[1])) return true
  // 未有首个提交的仓库 HEAD 为空。
  if (!git?.files?.length || !git.branch) return false
  if (args[1] === 'commit') return !!git.stagedDiff && !!git.author
  const paths = args.slice(args[1] === 'add' ? 2 : 3)
  return paths.length === git.files.length && paths.every((file, i) =>
    file === git.files[i] && (args[1] !== 'add' || !!git.fileHashes?.[file]))
}

// 旧审批也会显示任务的当前状态。只有申请和任务同时指向所看版本才允许决策。
export function canDecide(item: Approval, task: Task, p6 = false, p7 = false) {
  return item.status === 'PENDING' && item.taskStatus === 'WAITING_APPROVAL' &&
    task.status === 'WAITING_APPROVAL' && matchesScope(item, task, p6, p7) &&
    task.agentId === item.agentId && task.id === item.taskId && task.conversationId === item.conversationId &&
    task.approvalId === item.id && Number.isInteger(item.version) && item.version > 0
}

// 主动预览的命令没有模型。只有本轮模型申请能在批准时单独授权继续，拒绝不附带选项。
export function canAutoContinue(item: Approval, task: Task, p6: boolean, p7 = false) {
  return ((p6 && isProjectApproval(item)) || (p7 && item.deliveryType === 'SKILL_SCRIPT')) &&
    !!task.model && canDecide(item, task, p6, p7)
}

export function decisionBody(item: Approval, task: Task, p6: boolean, autoContinue: boolean, p7 = false) {
  if (!autoContinue) return { version: item.version }
  if (!canAutoContinue(item, task, p6, p7)) throw new Error('当前申请不支持自动继续，请重新核对。')
  return { version: item.version, autoContinue: true }
}

export function samePreview(a: Approval, b: Approval) {
  if (isSkillApproval(a) && (!isSkillApproval(b) || JSON.stringify(a.skillChange) !== JSON.stringify(b.skillChange) ||
      JSON.stringify(a.skillScript) !== JSON.stringify(b.skillScript))) return false
  return a.agentId === b.agentId && a.taskId === b.taskId && a.id === b.id && a.version === b.version &&
    a.relativePath === b.relativePath && a.fileName === b.fileName && a.deliveryType === b.deliveryType &&
    a.sha256 === b.sha256 && a.sizeBytes === b.sizeBytes && a.content === b.content && a.action === b.action &&
    a.conversationId === b.conversationId && JSON.stringify(a.projectOperation) === JSON.stringify(b.projectOperation)
}

export function revisionError(current: PlatformApproval, fields: Revision) {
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

export function revisionBody(current: PlatformApproval, fields: Revision) {
  // 仅改文件名时省略正文，避免文本控件的换行规范化改变实际保存的字节。
  return {
    version: current.version, deliveryType: fields.deliveryType, fileName: fields.fileName,
    ...(current.content !== fields.content ? { content: fields.content } : {}),
  }
}

const projectErrors: Record<string, string> = {
  PROJECT_FILE_CHANGED: '原文件已变化，未覆盖外部修改。请重新提交任务并核对差异。',
  PROJECT_FILE_UNAVAILABLE: '无法访问目标文件，请检查文件和目录。',
  PROJECT_UNAVAILABLE: '项目不可用，请检查原目录及访问权限。',
  PROJECT_PATH_DENIED: '路径超出项目允许的范围。',
  COMMAND_CHANGED: '程序或项目索引已变化，请重新提交任务并审批。',
  COMMAND_UNAVAILABLE: '无法使用所需程序或项目索引。',
  COMMAND_FAILED: '命令执行失败，请核对执行记录。',
  COMMAND_TIMEOUT: '命令已超时，请核对执行记录及本机状态。',
}

export function approvalStep(item: ProjectApproval | SkillApproval, steps: Step[]) {
  const step = steps.find(row => row.approvalId === item.id)
  if (step && (step.taskId !== item.taskId || step.kind !== item.deliveryType ||
      (isProjectApproval(item) && step.stepNo !== item.version) ||
      (isSkillApproval(item) && item.skillResult?.executionId && step.executionId && step.executionId !== item.skillResult.executionId))) {
    throw new Error('审批与操作步骤不一致，请重新核对。')
  }
  return step
}

function projectOutcome(item: ProjectApproval, step?: Step, historical = false) {
  if (item.status === 'REJECTED') return '已拒绝申请，未执行项目操作。'
  if (item.status === 'CANCELLED') return '已取消任务，未执行项目操作。'
  if (item.status === 'PENDING') return '仅授权本次操作。如需更改范围，请拒绝或取消后重新提交任务。'
  if (item.status !== 'APPROVED') return '申请已失效，请核对最新记录。'
  // 继续后 taskStatus 代表最新一轮，历史审批只看它自己的步骤和执行结果。
  if (historical && !step) return '未找到本次操作的步骤，请核对审批记录。'
  const status = step?.status ?? item.taskStatus
  const code = step ? step.errorCode : item.errorCode
  if (status === 'SAVING' || status === 'RUNNING') return '已批准，正在执行项目操作。'
  if (status === 'CANCELLED') return '已取消执行，请核对本机是否已有变更。'
  if (status === 'PENDING_REVIEW') {
    if (item.deliveryType === 'PROJECT_FILE_BATCH') return '请逐项核对已生效、待核对和跳过的文件及新目录。请勿重复写入或自动回滚。'
    return (projectErrors[code ?? ''] || '执行结果不确定，请先核对执行记录及本机状态。') + '请勿重复执行。'
  }
  if (status === 'INTERRUPTED') return '任务已中断，请核对本机实际状态。'
  if (status === 'FAILED') return projectErrors[code ?? ''] || '项目操作失败，请核对执行记录。'
  // 人工核对可改变任务终态，不能据此断言没有实际执行结果的命令成功。
  if (status !== 'COMPLETED' || code) return '请结合任务核对结论和本机记录确认执行结果。'
  if (item.deliveryType === 'PROJECT_FILE_BATCH') return '批量操作已结束，请逐项核对文件结果。'
  if (item.deliveryType === 'PROJECT_FILE') return '项目文件变更已完成。'
  const result = item.executionResult
  if (!result) return '尚无命令执行结果，请核对执行记录。'
  if (result.timedOut) return '命令已超时，请核对执行记录及本机状态。'
  return result.exitCode === 0 ? '命令执行成功。' : '命令执行失败，请核对退出码及输出。'
}

export function approvalOutcome(item: Approval, step?: Step, historical = false) {
  if (isSkillApproval(item)) return skillOutcome(item, step)
  if (isProjectApproval(item)) return projectOutcome(item, step, historical)
  if (!isPlatformApproval(item)) return '当前版本无法核对该类型，请升级客户端后处理。'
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
