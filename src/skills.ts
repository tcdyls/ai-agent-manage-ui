export type SkillScope = 'PUBLIC' | 'PRIVATE'
export type SkillSpace = { scope: 'PUBLIC' } | { scope: 'PRIVATE', agentId: string }
export interface Page<T> { items: T[], total: number, page: number, pageSize: number }
export interface SkillCapabilities {
  apiVersion: number
  runtimes: { type: 'PYTHON' | 'POWERSHELL' | 'SHELL', available: boolean, reason: string | null }[]
  scriptIsolationAvailable: boolean
  limits: {
    maxFiles: number, maxSkillBytes: number, maxTextBytes: number, maxSelected: number
    maxScanItems: number, previewTtlSeconds: number, scriptTimeoutSeconds: number, maxOutputBytes: number
  }
}

export const sources = { CREATED: '平台新建', IMPORTED: '导入副本', LINKED: '本地关联', COPIED: '独立副本' }
export const healthLabels = {
  READY: '正常', MISSING: '目录缺失', REPLACED: '目录被替换', INVALID: '内容无效',
  CONFLICT: '名称冲突', UNREADABLE: '无法读取', CLEANUP_PENDING: '清理未完成',
}
export const reasons: Record<string, string> = {
  SKILL_UNAVAILABLE: '技能未找到或当前不可用',
  DISABLED: '已停用', AGENT_DISABLED: '智能体已停用', OPTED_OUT: '仅本助手停用',
  SHADOWED: '被同名专属技能覆盖', SOURCE_INVALID: '来源不可用', PRIVATE_INVALID: '同名专属技能异常，已暂停此名称',
}
export type Preference = 'FOLLOW' | 'DISABLED'
export interface SkillItem {
  id: string, scope: SkillScope, agentId: string | null, name: string, description: string
  source: keyof typeof sources, version: number, revision: number, enabled: boolean
  health: keyof typeof healthLabels, hasScripts: boolean, updatedAt: number
  preference?: Preference | null, effective?: boolean, reason?: string | null, winningSkillId?: string | null
}
export interface SkillFile {
  path: string, kind: 'ENTRY' | 'REFERENCE' | 'ASSET' | 'SCRIPT' | 'OTHER', sizeBytes: number
  sha256: string, editable: boolean, mediaType: string
}
export interface SkillDetail extends SkillItem {
  files: SkillFile[], externalPath?: string | null, lastSyncAt?: number | null, errorCode?: string | null
}
const problems: Record<string,string> = {
  SKILL_NAME_CONFLICT:'当前空间已有同名技能，请改名后重试。',
  SKILL_ROOT_CONFLICT:'目录已关联或与其他目录重叠，请核对实际路径。',
  SKILL_SOURCE_CHANGED:'来源或目录身份已改变，请重新核对。',
  SKILL_SOURCE_MISSING:'找不到原目录，请先恢复原件或重新关联。',
  SKILL_SOURCE_UNREADABLE:'无法读取原目录，请核对本机访问权限。',
  SKILL_WRITE_UNCERTAIN:'写回结果待人工核对，请检查原件后重新关联。',
  SKILL_PATH_DENIED:'该路径不允许接入，请检查链接、权限和敏感文件。',
  SKILL_LIMIT_EXCEEDED:'文件数量或大小超限，请缩小范围。',
  INVALID_SKILL:'技能格式无效，请检查 SKILL.md 和文件清单。',
  INVALID_SKILL_PATH:'目录或文件路径无效，请核对名称及路径。',
}
export function skillProblem(code?: string | null) {
  return code ? problems[code] || code : ''
}
export const origins = {
  CREATE: '用户新建', IMPORT: '导入', LINK: '关联目录', SAVE: '用户保存', SYNC: '外部同步',
  APPROVED: '建议获批', COPY: '复制', PUBLISH: '发布', RESTORE: '恢复历史', RELINK: '重新关联',
}
export const actors = { USER: '用户', AGENT: '智能体', EXTERNAL: '外部' }
export interface SkillVersion {
  version: number, createdAt: number, origin: keyof typeof origins, actor: keyof typeof actors
  summary: string | null, taskId: string | null, restoredFrom: number | null
}
export interface SkillChange {
  path: string, changeType: 'ADD' | 'UPDATE' | 'DELETE', binary: boolean
  before: string | null, after: string | null, beforeSha256: string | null, afterSha256: string | null
  beforeBytes: number | null, afterBytes: number | null
}
export type SkillInput = { path: string, text?: string, base64?: string, keepPath?: string }

export const actionNames = {
  CREATE: '新建技能', EDIT: '保存修改', SET_ENABLED: '更改启用状态', RESTORE: '恢复历史版本',
  COPY: '复制到智能体', PUBLISH: '发布为公共技能', RELINK: '重新关联',
}
type Existing = { skillId: string, expectedRevision: number }
export type SkillAction =
  | { action: 'CREATE', files: SkillInput[], enabled: boolean }
  | Existing & (
    | { action: 'EDIT', baseVersion: number, files: SkillInput[] }
    | { action: 'SET_ENABLED', enabled: boolean }
    | { action: 'RESTORE', fromVersion: number }
    | { action: 'RELINK', rootPath: string }
    | { action: 'COPY' | 'PUBLISH', fromVersion: number, targetScope: SkillScope,
        targetAgentId: string | null, targetName: string, enabled: boolean }
  )
export interface SkillTarget {
  scope: SkillScope, agentId?: string | null, skillId?: string | null, name?: string, version?: number, externalPath?: string | null
  enabled?: boolean, revision?: number, source?: SkillItem['source']
}
export type Detail = string | number | boolean | null | Detail[] | { [key: string]: Detail }
export interface SkillPreviewData {
  previewId: string, action: SkillAction['action'], expiresAt: number, source: SkillTarget | null, target: SkillTarget
  changes: SkillChange[], impact: Record<string, Detail>, warnings: Detail[], blockingErrors: Detail[]
}
export interface SkillResult {
  operationId?: string, status: 'PREVIEW' | 'APPLIED' | 'FAILED' | 'PENDING_REVIEW' | 'EXPIRED'
  item?: SkillItem | null, version?: number | null, errorCode?: string | null
}
export type ScanMode = 'IMPORT' | 'LINK'
export interface Candidate {
  candidateId: string, name: string, description: string, inputPath: string, resolvedPath: string, aliases: string[]
  fileCount: number, sizeBytes: number, scripts: Detail[], conflict: Detail, selectable: boolean, reason: string | null
}
export type Scan = { scanId: string, mode: ScanMode, expiresAt: number, items: Candidate[] }
export type ScanResult = { scanId?: string, mode?: ScanMode, expiresAt?: number,
  items: {candidateId: string, status: 'APPLIED' | 'FAILED', skillId?: string, errorCode?: string}[] }
// GET 可能返回原候选，也可能返回带相同扫描信息的最终结果。只按已提交项逐项核对。
export function isScanResult(result: Scan | ScanResult, scan: Scan, selected: string[]): result is ScanResult {
  return (result.scanId == null || result.scanId === scan.scanId) && (result.mode == null || result.mode === scan.mode) &&
    result.items.length === selected.length && selected.every(id => result.items.some(row =>
      row.candidateId === id && 'status' in row && (row.status === 'APPLIED' || row.status === 'FAILED')))
}
// 预览 ID 将直接用于落盘，尤其要防止把另一个智能体或目录的预览当作当前操作。
export function previewIssue(space: SkillSpace, action: SkillAction, data: SkillPreviewData, item?: SkillItem) {
  const { source, target } = data
  const agent = space.scope === 'PRIVATE' ? space.agentId : null
  const shared = action.action === 'COPY' || action.action === 'PUBLISH'
  if (!data.previewId || data.action !== action.action || !target || !data.impact ||
      !Array.isArray(data.changes) || !Array.isArray(data.blockingErrors) || !Number.isFinite(data.expiresAt)) {
    return '变更预览不完整，暂时无法确认。'
  }
  if (target.scope !== (shared ? action.targetScope : space.scope) ||
      (target.agentId ?? null) !== (shared ? action.targetAgentId : agent)) return '目标空间不一致，请返回核对。'
  if (action.action !== 'CREATE') {
    if (!item || item.id !== action.skillId || source && (source.scope !== space.scope ||
        (source.agentId ?? null) !== agent || source.skillId && source.skillId !== item.id) ||
        !shared && target.skillId && target.skillId !== item.id ||
        shared && (!source || source.skillId !== item.id || source.version !== action.fromVersion)) {
      return '预览与选中的技能或版本不一致。'
    }
    if (action.action === 'RELINK' && (!source?.externalPath || !target.externalPath)) return '未能核对新旧目录，暂时无法关联。'
  }
  if ((data.impact.writeBack || (item?.source === 'LINKED' && ['EDIT','RESTORE'].includes(action.action))) &&
      !target.externalPath) return '未能核对原件的写回位置，请返回重新读取。'
  return ''
}
export interface DeleteItem {
  id: string, name: string, version: number, source: SkillItem['source'], mode: 'DELETE_MANAGED' | 'UNLINK'
  versionCount: number, externalPath?: string | null
}
export interface Deletion {
  skillId: string, revision: number, mode: DeleteItem['mode'], versionCount: number, externalPath?: string | null
  affectedAgents: Detail, fallbacks: Detail, activeTaskIds: string[], impact: Detail, expiresAt: number, deletionToken: string
}
export interface Cleanup {
  id: string, agentId: string | null, skillId: string | null, status: 'PENDING' | 'COMPLETED' | 'PENDING_REVIEW'
  remainingItems: number, impact: Detail
}
// 仅移除上次两类清单中已不存在的 ID，避免迟到的列表抹掉刚从 503 获得的清理入口。
export function reconcileCleanups(known: Map<string, string | undefined>, listed: Set<string>, entries: Cleanup[]) {
  const next = new Map<string, string | undefined>()
  for (const row of entries) {
    const original = known.get(row.id) ?? next.get(row.id)
    if (original && row.agentId && original !== row.agentId) throw new Error('清理归属已变化，请核对后重试。')
    next.set(row.id, row.agentId ?? original)
  }
  for (const id of listed) if (!next.has(id)) known.delete(id)
  for (const [id, owner] of next) known.set(id, owner)
  return new Set(next.keys())
}
export function spaceOf(item: SkillItem): SkillSpace {
  if (item.scope === 'PUBLIC') return { scope: 'PUBLIC' }
  if (item.scope === 'PRIVATE' && item.agentId) return { scope: 'PRIVATE', agentId: item.agentId }
  throw new Error('无法核对技能归属。')
}
export function baseOf(item: SkillItem) {
  return { skillId: item.id, expectedRevision: item.revision }
}
export function sizeLabel(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KiB'
  return (bytes / 1048576).toFixed(1) + ' MiB'
}

// 影响与警告可能逐项列出路径和阻塞原因。完整保留未知项，不能仅展示计数。
const fields: Record<string, string> = {
  overrides: '优先使用专属版',
  affectedAgents: '受影响的智能体', affectedAgentCount: '受影响智能体数量', shadowedNames: '优先使用专属版',
  fallbacks: '将恢复使用', fallbackNames: '将恢复使用', scripts: '脚本', writeBack: '写回原件',
  externalPath: '原目录', path: '文件', reason: '原因', message: '说明', code: '提示码',
  runtime: '运行环境', available: '可用', relativePath: '相对路径', content: '正文', type: '类型',
}
export function describe(value: Detail | undefined): string {
  if (value == null) return ''
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (Array.isArray(value)) return value.map(describe).filter(Boolean).join('、')
  if (typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => {
    const label = describe(v)
    return label ? [(fields[k] ?? k) + '　' + label] : []
  }).join('\n')
  return String(value)
}
