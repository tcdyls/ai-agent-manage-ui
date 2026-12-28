import { afterEach, describe, expect, it, vi } from 'vitest'
import { getProject, inProject, listDirectory, projectError, projectIssue } from '../src/projects'
import { filterConversations, refreshProjects, select, store } from '../src/store'
import type { Conversation } from '../src/types'

const session = (id: string, projectId: string | null): Conversation => ({
  id, projectId, agentId: 'a', createdAt: 1, updatedAt: 2, lastTaskId: null, lastTaskStatus: null, threadId: null,
  title: '同名会话', projectName: '同名项目', archived: false, archivedAt: null,
})
const old = session('t1', 'old')
const replacement = session('t2', 'new')
const plain = session('t3', null)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  store.agents = []
  store.projects = []
  store.conversations = {}
  store.projectFilter = '*'
  store.p5 = null
  store.projectError = ''
  select('')
})

describe('本机项目和会话', () => {
  it('支持包含中文和空格的本机目录，拒绝根目录、网络、相对路径和浏览器占位值', () => {
    expect(projectError('项目', 'D:\\工作 区\\demo')).toBe('')
    for (const path of ['D:\\', 'D:/', 'D:/projects/../other', 'C:\\fakepath\\file.txt', '//host/path', 'demo']) {
      expect(projectError('项目', path)).not.toBe('')
    }
    expect(projectError('   ')).not.toBe('')
  })
  it('目录相对路径只编码一次，根目录不发查询参数', async () => {
    const urls: URL[] = []
    vi.stubGlobal('fetch', async (url: string) => { urls.push(new URL(url)); return Response.json({ items: [], truncated: false }) })
    await listDirectory('p')
    await listDirectory('p', 'src/数据 + #100%')
    expect(urls[0].search).toBe('')
    expect(urls[1].searchParams.get('path')).toBe('src/数据 + #100%')
  })
  it('旧会话不自动获得同名新项目的访问权', () => {
    store.projects = [{ id: 'new', name: '同名项目', rootPath: 'D:/demo', available: true, updatedAt: 1, createdAt: 1, lastUsedAt: null }]
    store.p5 = true
    expect(projectIssue(old)).toContain('移除')
    expect(projectIssue(replacement)).toBe('')
    store.projects[0].available = false
    expect(projectIssue(replacement)).toContain('不可用')
    expect(projectIssue(plain)).toBe('')
    expect(inProject(old, 'new')).toBe(false)
    expect(inProject(plain, '')).toBe(true)
  })
  it('目录复查发现项目不可用时，列表和会话一同阻止新操作', async () => {
    const item = { id: 'new', name: '项目', rootPath: 'D:/demo', available: true, updatedAt: 1, createdAt: 1, lastUsedAt: null }
    store.p5 = true
    store.projects = [item]
    vi.stubGlobal('fetch', async () => Response.json({ ...item, available: false }))
    await getProject(item.id)
    expect(store.projects[0].available).toBe(false)
    expect(projectIssue(replacement)).toContain('不可用')

    const late = getProject(item.id)
    store.projects = [{ ...item, available: true }]
    await late
    expect(projectIssue(replacement)).toBe('')
  })
  it('只有明确的 404 才回退旧版，网络异常不能绕过模型验证', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({}, { status: 404 }))
      .mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(Response.json([])))
    await refreshProjects()
    expect(store.p5).toBe(false)
    await refreshProjects()
    expect(store.p5).toBeNull()
    await refreshProjects()
    expect(store.p5).toBe(true)
  })
  it('筛选查询保留其他项目会话，无项目筛选涵盖后续页，跨项目定位不改绑', async () => {
    store.agents = [{ id: 'a', createdAt: 0, updatedAt: 0, name: '甲', description: '', enabled: true, prompt: '', status: 'IDLE' }]
    store.conversations.a = [old, replacement, plain]
    select('a', 't1')
    const queries: URLSearchParams[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      const query = new URL(url).searchParams
      queries.push(query)
      if (query.get('archived') === 'true') return Response.json([])
      if (query.has('projectId')) return Response.json([replacement])
      if (query.get('offset') === '100') return Response.json([plain])
      return Response.json([old, replacement, ...Array.from({ length: 98 }, (_, i) => session('p' + i, 'old'))])
    })
    await filterConversations('new')
    expect(queries.every(q => q.get('projectId') === 'new')).toBe(true)
    expect(store.conversationId).toBe('t2')
    expect(store.conversations.a).toHaveLength(3)
    await filterConversations('')
    expect(store.conversationId).toBe('t3')
    select('a', 't1')
    expect(store.projectFilter).toBe('*')
    expect(store.currentConversation?.projectId).toBe('old')
  })
})
