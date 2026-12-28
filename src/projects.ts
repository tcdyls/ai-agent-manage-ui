import { api } from './api'
import { store } from './store'
import type { Conversation } from './types'

export interface Project {
  id: string
  name: string
  rootPath: string
  available: boolean
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

export interface Directory {
  items: { path: string, directory: boolean, sizeBytes: number }[]
  truncated: boolean
}

export function projectPath(id: string) {
  return '/api/projects/' + encodeURIComponent(id)
}

export async function getProject(id: string) {
  const previous = store.projects.find(item => item.id === id)
  const project = await api<Project>(projectPath(id))
  if (project.id !== id) throw new Error('项目与当前选择不一致，请刷新。')
  // 浏览和审批可能先发现原目录已失效。同步侧栏与输入框，避免旧请求覆盖后来刷新的列表。
  if (previous && store.projects.includes(previous)) previous.available = project.available
  return project
}

// 只使用后端返回的目录相对路径，不把本机根目录拼入 URL。
export function listDirectory(id: string, path = '') {
  const query = path ? '?' + new URLSearchParams({ path }) : ''
  return api<Directory>(projectPath(id) + '/files' + query)
}

export function projectError(name: string, rootPath?: string) {
  if (!name.trim() || name.length > 120) return '请输入项目名称，最多 120 个字符。'
  if (rootPath === undefined) return ''
  if (rootPath.length > 2048 || !/^[a-z]:[\\/][^\\/]/i.test(rootPath) ||
      rootPath.split(/[\\/]/).some(part => part === '..' || part === '.' || part.toLowerCase() === 'fakepath')) {
    return '请填写本机已有文件夹的完整路径，不能使用盘符根目录、网络路径或相对路径。'
  }
  return ''
}

// 全部、无项目和具体项目按标识区分。重名或在同一目录重新登记都不能接管旧会话。
export function inProject(c: Conversation, filter: string) {
  return filter === '*' || (c.projectId ?? '') === filter
}

export function projectIssue(c: Conversation) {
  if (!c.projectId) return ''
  if (!store.p5 || store.projectError) return '暂时无法核实项目状态，请重新同步。'
  const project = store.projects.find(item => item.id === c.projectId)
  if (!project) return '项目已移除，仍可查看历史。请为新项目创建会话。'
  return project.available ? '' : '项目目录不可用，请检查原目录、权限或是否被替换。'
}

export function projectTitle(c: Pick<Conversation, 'projectId' | 'projectName'>) {
  if (!c.projectId) return '无项目'
  return store.projects.find(p => p.id === c.projectId)?.name || c.projectName || c.projectId
}
