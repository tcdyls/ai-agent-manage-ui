import { api, fileBlob, saveBlob } from './api'
import type { Candidate, Cleanup, Deletion, Page, Preference, Scan, ScanMode, ScanResult, SkillAction, SkillChange,
  SkillDetail, SkillFile, SkillItem, SkillPreviewData, SkillResult, SkillSpace, SkillVersion } from './skills'

export const publicSpace = { scope: 'PUBLIC' } as const
export function owner(space: SkillSpace) {
  if (space.scope === 'PUBLIC') return undefined
  if (!space.agentId) throw new Error('请先核对所属智能体。')
  return space.agentId
}
function root(space: SkillSpace) {
  return '/api/skills/' + (space.scope === 'PUBLIC' ? 'public' : 'private')
}
function itemPath(space: SkillSpace, id: string) {
  return root(space) + '/items/' + encodeURIComponent(id)
}
function query(values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  return '?' + params
}
function checkItem(space: SkillSpace, item: SkillItem, id?: string) {
  if (item.scope !== space.scope || (item.agentId ?? undefined) !== owner(space) || (id && item.id !== id)) {
    throw new Error('技能与目标空间不一致，请重新读取。')
  }
}
export interface Filters { q: string, source: string, enabled: string, health: string }
export async function skillList(space: SkillSpace, filters: Filters, page: number) {
  const data = await api<Page<SkillItem>>(root(space) + '/items' + query({ ...filters, page, pageSize: 20 }), { agentId: owner(space) })
  data.items.forEach(item => checkItem(space, item))
  return data
}
export async function effectiveSkills(agentId: string, view: 'PUBLIC' | 'EFFECTIVE', q: string, page: number) {
  const data = await api<Page<SkillItem>>('/api/skills/effective' + query({ view, q, page, pageSize: 20 }), { agentId })
  for (const item of data.items) {
    checkItem(view === 'PUBLIC' || item.scope === 'PUBLIC' ? publicSpace : { scope: 'PRIVATE', agentId }, item)
  }
  return data
}
export async function skillDetail(space: SkillSpace, id: string) {
  const data = await api<SkillDetail>(itemPath(space, id), { agentId: owner(space) })
  checkItem(space, data, id)
  return data
}
export function refreshSkills(space: SkillSpace, skillId?: string) {
  return api<{ items: {skillId: string, status: 'UNCHANGED' | 'UPDATED' | 'UNAVAILABLE', version: number, errorCode: string | null}[] }>(
    root(space) + '/refresh', { agentId: owner(space), body: skillId ? { skillId } : {}, method: 'POST' })
}
export function setPreference(agentId: string, id: string, preference: Preference, expectedPreference: Preference) {
  return api<SkillItem>('/api/skills/public/' + encodeURIComponent(id) + '/preference',
    { agentId, method: 'PUT', body: { preference, expectedPreference } })
}
export function skillHistory(space: SkillSpace, page: number) {
  return api<Page<Record<string, import('./skills').Detail>>>(root(space) + '/history' + query({ page, pageSize: 20 }), { agentId: owner(space) })
}
export function skillVersions(space: SkillSpace, id: string, page: number) {
  return api<Page<SkillVersion>>(itemPath(space, id) + '/versions' + query({ page, pageSize: 20 }), { agentId: owner(space) })
}
function versionPath(space: SkillSpace, id: string, version: number) {
  if (!Number.isSafeInteger(version) || version < 1) throw new Error('版本号无效。')
  return itemPath(space, id) + '/versions/' + version
}
export function skillVersion(space: SkillSpace, id: string, version: number) {
  return api<SkillVersion & {files: SkillFile[]}>(versionPath(space, id, version), { agentId: owner(space) })
}
export function skillFile(space: SkillSpace, id: string, version: number, path: string) {
  return fileBlob(versionPath(space, id, version) + '/file' + query({ path }), owner(space))
}
export async function exportSkill(space: SkillSpace, item: Pick<SkillItem, 'name' | 'id' | 'version'>, version = item.version) {
  const blob = await fileBlob(versionPath(space, item.id, version) + '/export', owner(space))
  if (!['application/zip', 'application/octet-stream', 'application/x-zip-compressed'].includes(blob.type.split(';')[0])) {
    throw new Error('未收到有效的技能压缩包。')
  }
  saveBlob(blob, item.name + '-v' + version + '.zip')
}
export function skillDiff(space: SkillSpace, id: string, from: number, to: number) {
  return api<{changes: SkillChange[]}>(itemPath(space, id) + '/diff' + query({ from, to }), { agentId: owner(space) })
}
export function previewSkill(space: SkillSpace, body: SkillAction) {
  return api<SkillPreviewData>(root(space) + '/previews', { agentId: owner(space), method: 'POST', body })
}
// 确认仅消费已核对的 ID。丢失回执后只查结果，不能把草稿再发一次。
export function previewResult(space: SkillSpace, id: string, confirm = false) {
  return api<SkillResult>(root(space) + '/previews/' + encodeURIComponent(id) + (confirm ? '/confirm' : ''),
    { agentId: owner(space), method: confirm ? 'POST' : 'GET' })
}
export function scanSkills(space: SkillSpace, rootPath: string, mode: ScanMode) {
  return api<Scan>(root(space) + '/scans', { agentId: owner(space), method: 'POST', body: { rootPath, mode } })
}
export function confirmScan(space: SkillSpace, id: string, selections: { candidateId: Candidate['candidateId'], enabled: boolean }[]) {
  return api<ScanResult>(root(space) + '/scans/' + encodeURIComponent(id) + '/confirm',
    { agentId: owner(space), method: 'POST', body: { selections } })
}
export function scanResult(space: SkillSpace, id: string) {
  return api<ScanResult | Scan>(root(space) + '/scans/' + encodeURIComponent(id), { agentId: owner(space) })
}
export function deletionPreview(space: SkillSpace, id: string) {
  return api<Deletion>(itemPath(space, id) + '/deletion-preview', { agentId: owner(space), method: 'POST' })
}
export function deleteSkill(space: SkillSpace, id: string, token: string) {
  return api<void>(itemPath(space, id), { agentId: owner(space), method: 'DELETE', token })
}
export async function cleanupList() {
  const results = await Promise.all(['PENDING','PENDING_REVIEW'].map(status =>
    api<{ items: Cleanup[] }>('/api/skills/cleanups?status=' + status)))
  return results.flatMap(r => r.items)
}
export function readCleanup(id: string, agentId?: string, retry = false) {
  return api<Cleanup>('/api/skills/cleanups/' + encodeURIComponent(id) + (retry ? '/retry' : ''),
    { agentId, method: retry ? 'POST' : 'GET' })
}
