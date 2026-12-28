import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanupList, confirmScan, deleteSkill, effectiveSkills, owner, previewResult, previewSkill, publicSpace, readCleanup,
  scanSkills, setPreference, skillDetail, skillFile, skillList, skillVersion } from '../src/skillApi'

const space = { scope:'PRIVATE', agentId:'a' } as const
const request = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ items:[] }))
function last() {
  const [url, opts] = request.mock.calls.at(-1)!
  return { url:new URL(url), headers: new Headers(opts.headers), method:opts.method,
    body: opts.body ? JSON.parse(String(opts.body)) : undefined }
}

beforeEach(() => {
  vi.stubGlobal('fetch',request)
  vi.spyOn(console,'info').mockImplementation(() => {})
  vi.spyOn(console,'error').mockImplementation(() => {})
})
afterEach(() => {
  request.mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('P7 读写协议', () => {
  it('清理同时发现可重试和待人工核对的条目，数量不能当作文件数组', async () => {
    request.mockResolvedValueOnce(Response.json({items:[{id:'c',status:'PENDING',remainingItems:1}]}))
    request.mockResolvedValueOnce(Response.json({items:[{id:'d',status:'PENDING_REVIEW',remainingItems:2}]}))
    expect((await cleanupList()).map(row => [row.id,row.remainingItems])).toEqual([['c',1],['d',2]])
    expect(request.mock.calls.map(([path]) => new URL(path).searchParams.get('status'))).toEqual(['PENDING','PENDING_REVIEW'])
  })
  it('公共请求无智能体头，忽略空筛选，专属请求按所属空间读取', async () => {
    await skillList(publicSpace,{ q:'周报 + ?', source:'', health:'', enabled:'false' },2)
    expect(last().headers.has('X-Agent-Id')).toBe(false)
    expect(Object.fromEntries(last().url.searchParams)).toEqual({ q:'周报 + ?',enabled:'false',page:'2',pageSize:'20' })
    await effectiveSkills('a','PUBLIC','',1)
    expect(last().headers.get('X-Agent-Id')).toBe('a')
    expect(last().url.searchParams.get('view')).toBe('PUBLIC')
    expect(() => owner({ scope:'PRIVATE', agentId:'' })).toThrow()
  })
  it('拒绝串角色响应和错误的原始版本', async () => {
    request.mockResolvedValueOnce(Response.json({ id:'x', scope:'PRIVATE', agentId:'b' }))
    await expect(skillDetail(space,'x')).rejects.toThrow('目标空间')
    request.mockResolvedValueOnce(Response.json({ items:[{ id:'x',scope:'PRIVATE',agentId:'b' }] }))
    await expect(effectiveSkills('a','EFFECTIVE','',1)).rejects.toThrow('目标空间')
    expect(() => skillVersion(space,'x',0)).toThrow('版本号')
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('预览绑定修改前版本，确认无正文，结果查询不重复确认', async () => {
    const edit = { action:'EDIT' as const,skillId:'s',expectedRevision:2,baseVersion:1,files:[{ path:'SKILL.md',text:'example' }] }
    await previewSkill(space,edit)
    expect(last().body).toEqual(edit)
    await previewResult(space,'p/q',true)
    expect(last().url.pathname).toBe('/api/skills/private/previews/p%2Fq/confirm')
    expect(last().body).toBeUndefined()
    await previewResult(space,'p/q')
    expect(last().method).toBe('GET')
    expect(last().url.pathname).toBe('/api/skills/private/previews/p%2Fq')
  })
  it('扫描和确认按同一空间分离，确认只提交勾选项', async () => {
    await scanSkills(space,'D:\\Test','LINK')
    expect(last().body).toEqual({ rootPath:'D:\\Test', mode:'LINK' })
    await confirmScan(space,'scan',[{ candidateId:'choice',enabled:false }])
    expect(last().body).toEqual({ selections:[{candidateId:'choice',enabled:false}] })
    expect(last().headers.get('X-Agent-Id')).toBe('a')
    await setPreference('a','t','DISABLED','FOLLOW')
    expect(last().body).toEqual({ preference:'DISABLED', expectedPreference:'FOLLOW' })
    expect(last().method).toBe('PUT')
  })
  it('删除确认仅用单次头，清理保留原智能体身份', async () => {
    request.mockResolvedValueOnce(Response.json({ code:'SKILL_CLEANUP_PENDING',message:'部分失败',cleanupId:'r' },{status:503}))
    await expect(deleteSkill(space,'skill','single-use')).rejects.toMatchObject({ details:{ cleanupId:'r' } })
    expect(last().method).toBe('DELETE')
    expect(last().headers.get('X-Deletion-Token')).toBe('single-use')
    expect(last().url.href).not.toContain('single-use')
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('single-use')
    await readCleanup('r','a',true)
    expect(last().url.pathname).toBe('/api/skills/cleanups/r/retry')
    expect(last().headers.get('X-Agent-Id')).toBe('a')
    expect(last().headers.has('X-Deletion-Token')).toBe(false)
  })
  it('只读文件保留版本和完整相对路径，拒绝错误页', async () => {
    request.mockResolvedValueOnce(new Response('page',{headers:{'content-type':'text/html'}}))
    await expect(skillFile(publicSpace,'s',2,'references/表 & 格.md')).rejects.toMatchObject({ code:'INVALID_ATTACHMENT' })
    expect(last().url.pathname).toBe('/api/skills/public/items/s/versions/2/file')
    expect(last().url.searchParams.get('path')).toBe('references/表 & 格.md')
  })
})
