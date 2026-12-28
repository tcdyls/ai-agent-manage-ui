import { api, ApiError, fileBlob } from './api'
import type { Approval, ApprovalDetail } from './approvals'
import type { Step } from './operations'
import { sources, type Detail, type SkillCapabilities, type SkillChange, type SkillFile } from './skills'
import { scriptError, type SkillExecution } from './skillExecutions'

interface Proposal {
  action: 'CREATE' | 'EDIT'
  skillId: string | null
  baseVersion: number | null
  scope: 'PRIVATE'
  name: string
  enabled: boolean
  source: keyof typeof sources
  effects: Record<string, Detail>
  revision: number | null
  rootKey: string | null
  sha256: string
  baseSha256: string | null
  reason: string
  impact: string
  writeBack: boolean
  externalPath: string | null
  changes: SkillChange[]
}

interface Script {
  skillId: string
  skillVersion: number
  name: string
  relativePath: string
  runtime: SkillCapabilities['runtimes'][number]['type']
  executable: string
  runtimeSha256: string
  args: string[]
  cwd: string
  inputs: { displayName: string, path: string, sizeBytes: number, sha256: string, sourceType: string }[]
  outputs: string[]
  packageSha256: string
  network: boolean
  timeoutSeconds: number
  reason: string
  impact: string
  returnToModel: string
}

interface SkillDetail extends ApprovalDetail {
  content?: null
  relativePath?: null
  projectOperation?: null
  skillResult: {
    status: Step['status']
    skillId: string | null
    version: number | null
    executionId: string | null
    errorCode: string | null
  } | null
}
export interface ChangeApproval extends SkillDetail {
  deliveryType: 'SKILL_CHANGE'
  skillChange: Proposal
  skillScript: null
}
export interface ScriptApproval extends SkillDetail {
  deliveryType: 'SKILL_SCRIPT'
  skillChange: null
  skillScript: Script
}
export type SkillApproval = ChangeApproval | ScriptApproval

export function isSkillApproval(item: Approval): item is SkillApproval {
  return item.deliveryType === 'SKILL_CHANGE' || item.deliveryType === 'SKILL_SCRIPT'
}

const staleReasons: Record<string, string> = {
  SKILL_SOURCE_CHANGED: '关联目录中的原文件已变化，请先核对目录内容。',
  SKILL_REVISION_CONFLICT: '技能已被其他操作修改，请核对最新版本。',
  SKILL_NAME_CONFLICT: '技能名称已被占用，请核对同名技能。',
  SKILL_VERSION_NOT_FOUND: '原技能版本已不可用。',
  SKILL_SNAPSHOT_MISSING: '原技能快照已不可用，请另发新任务。',
  SKILL_RUNTIME_UNAVAILABLE: '解释器已不可用，请检查运行环境。',
  SKILL_ISOLATION_UNAVAILABLE: '隔离环境已不可用，无法运行脚本。',
  SKILL_ACTION_DENIED: '本次操作已不在授权范围内。',
}

export function approvalFailure(cause: unknown) {
  const message = (cause as Error).message
  if (!(cause instanceof ApiError) || cause.code !== 'SKILL_APPROVAL_STALE') return message
  const reason = staleReasons[cause.details.reason ?? '']
  return reason ? message + '。' + reason : message
}

// 执行包和产出只能使用相对路径。真实目录及链接边界仍由服务端核验。
function relativePath(path: string) {
  return !!path && !/[:\\]/.test(path) && path.split('/').every(part => part && part !== '..' && part !== '.')
}

// 审批只可创建或修改当前角色的专属技能。不能夹带项目操作、发布、关联变更或另一个脚本申请。
export function validSkillScope(item: SkillApproval) {
  if (item.action !== item.deliveryType || item.projectOperation || item.content != null || item.artifactId) return false
  if (item.deliveryType === 'SKILL_CHANGE') {
    const change = item.skillChange
    if (item.skillScript || change?.scope !== 'PRIVATE' || !change.name || !change.reason || !change.impact ||
        typeof change.writeBack !== 'boolean' || change.writeBack !== !!change.externalPath ||
        !Array.isArray(change.changes) || !change.changes.length) return false
    if (!change.changes.every(file => file?.path && typeof file.binary === 'boolean' &&
      ['ADD', 'UPDATE', 'DELETE'].includes(file.changeType) && (file.binary ||
        ((file.changeType === 'ADD' ? file.before === null : typeof file.before === 'string') &&
         (file.changeType === 'DELETE' ? file.after === null : typeof file.after === 'string'))))) return false
    if (change.action === 'CREATE') {
      return change.skillId == null && change.baseVersion == null && !change.writeBack &&
        change.changes.every(file => file.changeType === 'ADD') && change.changes.some(file => file.path === 'SKILL.md')
    }
    return change.action === 'EDIT' && !!change.skillId && Number.isInteger(change.baseVersion) && change.baseVersion! > 0
  }
  const script = item.skillScript
  return !item.skillChange && !!script?.skillId && Number.isInteger(script.skillVersion) && script.skillVersion > 0 &&
    !!script.name && !!script.relativePath && !!script.executable && !!script.cwd && !!script.runtime &&
    !!script.reason && !!script.impact && !!script.returnToModel && typeof script.network === 'boolean' &&
    /^[0-9a-f]{64}$/i.test(script.packageSha256) && Number.isInteger(script.timeoutSeconds) && script.timeoutSeconds > 0 &&
    Array.isArray(script.args) && script.args.every(arg => typeof arg === 'string') &&
    Array.isArray(script.inputs) && script.inputs.every(input => input?.displayName && input.sourceType &&
      /^[0-9a-f]{64}$/i.test(input.sha256) && Number.isSafeInteger(input.sizeBytes) && input.sizeBytes >= 0) &&
    Array.isArray(script.outputs) && script.outputs.every(path => typeof path === 'string' && !!path)
}

// 能力或预览不可用时保留拒绝与取消入口，不能让用户通过旧确认绕过最新的执行限制。
export function approvalBlock(item: SkillApproval, caps?: SkillCapabilities) {
  if (!validSkillScope(item)) return '申请内容不完整或超出允许范围，请重新申请。'
  if (item.deliveryType === 'SKILL_CHANGE') {
    if (item.skillChange.changes.some(file => !relativePath(file.path))) return '变更路径超出技能目录，请重新申请。'
    if (item.skillChange.changes.some(file => file.binary)) return '含二进制变更，请拒绝后在技能编辑器中核对和替换。'
    const change = item.skillChange
    if (typeof change.enabled !== 'boolean' || !Object.hasOwn(sources, change.source) ||
        change.effects?.writeBack !== change.writeBack || (change.source === 'LINKED') !== change.writeBack ||
        (change.writeBack && !change.rootKey)) return '无法核对启用状态、来源或实际影响，请重新申请。'
    if (!change.sha256 || (change.action === 'EDIT' && (!change.baseSha256 || !change.revision))) return '缺少版本或目录摘要，请重新申请。'
    return ''
  }
  const script = item.skillScript
  if (!/^[0-9a-f]{64}$/i.test(script.runtimeSha256) || script.inputs.some(input => typeof input.path !== 'string')) {
    return '缺少解释器摘要或输入来源，请重新申请。'
  }
  if (!caps?.scriptIsolationAvailable) return '无法确认隔离环境可用，已阻止执行。'
  const runtime = caps.runtimes.find(entry => entry.type === script.runtime)
  if (!runtime?.available) return runtime?.reason || '缺少可用的解释器，请检查运行环境。'
  if (!relativePath(script.relativePath) || !script.outputs.every(relativePath)) return '脚本或输出路径超出允许范围。'
  if (script.network) return '申请包含网络访问，超出允许范围。'
  if (script.timeoutSeconds > caps.limits.scriptTimeoutSeconds) return '超时设置超过当前允许范围。'
  return ''
}

export interface ScriptPackage { files: SkillFile[], text: string }

function scriptFilesPath(item: ScriptApproval) {
  return '/api/approvals/' + encodeURIComponent(item.id) + '/script-files'
}

export async function readScriptText(item: ScriptApproval, path: string) {
  if (!relativePath(path)) throw new Error('文件路径超出冻结包范围。')
  const file = await fileBlob(scriptFilesPath(item) + '?path=' + encodeURIComponent(path), item.agentId)
  return new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
}

// 只读绑定到本次审批的执行包。不可改查技能当前版或外部原文件。
export async function readScriptPackage(item: ScriptApproval): Promise<ScriptPackage> {
  const { files } = await api<{ files: SkillFile[] }>(scriptFilesPath(item), { agentId: item.agentId })
  const path = item.skillScript.relativePath
  if (!Array.isArray(files) || !files.every(file => relativePath(file?.path) && file.sha256) ||
      !files.some(file => file.path === path)) throw new Error('冻结包清单不完整，请重新核对申请。')
  const text = await readScriptText(item, path)
  return { files, text }
}

export function matchesScript(item: ScriptApproval, execution: SkillExecution) {
  return execution.agentId === item.agentId && execution.approvalId === item.id && execution.taskId === item.taskId &&
    execution.skillId === item.skillScript.skillId && execution.skillVersion === item.skillScript.skillVersion &&
    (!item.skillResult?.executionId || item.skillResult.executionId === execution.id)
}

export function savedVersion(item: ChangeApproval) {
  const result = item.skillResult
  if (item.status === 'APPROVED' && item.skillChange && result?.skillId && result.version && !result.errorCode &&
      (!item.skillChange.skillId || result.skillId === item.skillChange.skillId) &&
      result.status === 'COMPLETED') {
    return { id: result.skillId, version: result.version }
  }
}

export function skillOutcome(item: SkillApproval, step?: Step) {
  const saving = item.deliveryType === 'SKILL_CHANGE'
  // 继续任务后，任务本身的错误可能属于另一轮，只能展示该审批与步骤的结果。
  const result = item.skillResult
  const status = result?.status ?? step?.status
  const code = result?.errorCode || step?.errorCode
  if (item.status === 'SUPERSEDED') return '申请已失效，请核对最新申请。' + (code ? scriptError(code) : '')
  if (item.status === 'REJECTED' || item.status === 'CANCELLED') {
    return (item.status === 'REJECTED' ? '已拒绝，' : '已取消，') + (saving ? '未保存技能。' : '未运行脚本。')
  }
  if (item.status === 'PENDING') return saving ? '只批准本次差异。保存只影响后续新任务，脚本不会运行。' : '仅批准本次执行。写回项目或再次运行均需另行审批。'
  if (code === 'SKILL_WRITE_UNCERTAIN') return scriptError(code)
  if (status === 'PENDING_REVIEW') return '已批准，结果待人工核对。请勿重复提交。'
  if (status === 'CANCELLED' && !saving) return '已批准，脚本执行已取消。'
  if (code || status === 'FAILED') return (saving ? '已批准，未保存。' : '已批准，执行未成功。') + (code ? scriptError(code) : '')
  if (item.deliveryType === 'SKILL_CHANGE') {
    const saved = savedVersion(item)
    if (saved) return '已保存为专属技能 v' + saved.version + '。'
    if (status === 'RUNNING' || (!status && item.taskStatus === 'SAVING')) return '已批准，正在保存技能。'
    return '已批准，请核对保存结果。'
  }
  return result?.executionId || step?.executionId ? '已批准，实际结果见本次脚本执行记录。' : '已批准，正在等待执行记录。'
}
