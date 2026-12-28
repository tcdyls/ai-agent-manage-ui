import { afterEach, describe, expect, it, vi } from 'vitest'
import { baseOf, describe as display, isScanResult, previewIssue, reconcileCleanups, sizeLabel, spaceOf, type Cleanup, type SkillItem, type Scan,
  type SkillPreviewData, type ScanResult, type SkillAction } from '../src/skills'
import { detectP7, handleEvent, skillRevisionFor, store } from '../src/store'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('管理空间与影响范围', () => {
  it('刷新两类清单时移除其他窗口已完成项，并保留 503 新增的原角色入口', () => {
    const known = new Map<string,string | undefined>()
    const row: Cleanup = { id:'old',agentId:null,skillId:'x',status:'PENDING',remainingItems:1,impact:null }
    let listed = reconcileCleanups(known,new Set(),[row])
    known.set('new','hidden')
    listed = reconcileCleanups(known,listed,[{ ...row,id:'review',status:'PENDING_REVIEW' }])
    expect([...known]).toEqual([['new','hidden'],['review',undefined]])
    listed = reconcileCleanups(known,listed,[{ ...row,id:'new',agentId:null }])
    expect([...known]).toEqual([['new','hidden']])
    reconcileCleanups(known,listed,[])
    expect(known.size).toBe(0)
  })
  it('清单归属冲突时不覆盖原有清理记录', () => {
    const known = new Map([['private','a'],['other','c']])
    const row: Cleanup = { id:'private',agentId:'b',skillId:null,status:'PENDING',remainingItems:1,impact:null }
    expect(() => reconcileCleanups(known,new Set(known.keys()),[row])).toThrow('清理归属')
    expect([...known]).toEqual([['private','a'],['other','c']])
  })
  it('查询扫描回执时核对选中项和批次，带原 scanId 的部分失败也能正常展示', () => {
    const scan: Scan = { scanId:'one', mode:'IMPORT', expiresAt:100, items:[] }
    const result: ScanResult = { ...scan, items:[{candidateId:'x',status:'APPLIED'},{candidateId:'y',status:'FAILED'}] }
    expect(isScanResult(result,scan,['x','y'])).toBe(true)
    expect(isScanResult(result,scan,['x','z'])).toBe(false)
    expect(isScanResult({ ...result,scanId:'two' },scan,['x','y'])).toBe(false)
    expect(isScanResult(scan,scan,['x'])).toBe(false)
  })
  it('拒绝跨空间的预览及无法确认新旧真实目录的关联', () => {
    const item = { id:'id',scope:'PRIVATE',agentId:'a',source:'LINKED',version:3,revision:5 } as SkillItem
    const source = { scope:'PRIVATE' as const, agentId:'a',skillId:'id',version:3,externalPath:'D:/old' }
    const target = { ...source, externalPath:'D:/new' }
    const action: SkillAction = { action:'RELINK',...baseOf(item),rootPath:'D:/new' }
    const data: SkillPreviewData = { previewId:'p',action:'RELINK',source,target,changes:[],warnings:[],impact:{},
      blockingErrors:[],expiresAt:100 }
    const validate = (view: SkillPreviewData) => previewIssue(spaceOf(item),action,view,item)
    expect(validate(data)).toBe('')
    expect(validate({ ...data,target:{ ...target,agentId:'b' } })).toContain('目标空间')
    expect(validate({ ...data,target:{ ...target,externalPath:null } })).toContain('目录')
    expect(validate({ ...data,source:{ ...source,skillId:'diff' } })).toContain('不一致')
  })
  it('管理权限取自条目本身，缺失所属角色时不能降为公共操作', () => {
    const item = { id:'id', scope:'PRIVATE', agentId:'a', revision:6, version:3 } as SkillItem
    expect(spaceOf(item)).toEqual({ scope:'PRIVATE', agentId:'a' })
    expect(spaceOf({ ...item, scope:'PUBLIC', agentId:null })).toEqual({ scope:'PUBLIC' })
    expect(() => spaceOf({ ...item, agentId:null })).toThrow()
    expect(baseOf(item)).toEqual({ skillId:'id', expectedRevision:6 })
  })
  it('展示完整脚本、外部写回、未知警告和空计数', () => {
    expect(display({ writeBack:false, affectedAgentCount:0, scripts:[{ path:'test.py', content:'a\nb' }], extra:'说明' }))
      .toBe('写回原件　否\n受影响智能体数量　0\n脚本　文件　test.py\n正文　a\nb\nextra　说明')
    expect([0,1024,52428800].map(sizeLabel)).toEqual(['0 B','1.0 KiB','50.0 MiB'])
  })
  it('私有和偏好事件合并刷新各自归属，公共事件更新所有角色', async () => {
    vi.useFakeTimers()
    const a = skillRevisionFor('a'), b = skillRevisionFor('b'), root = skillRevisionFor()
    handleEvent('skill.changed', '{"scope":"PRIVATE","agentId":"a","revision":2}')
    handleEvent('skill.preference.changed', '{"agentId":"a","skillId":"p"}')
    await vi.advanceTimersByTimeAsync(160)
    expect(skillRevisionFor('a')).toBe(a+1)
    expect(skillRevisionFor('b')).toBe(b)
    expect(skillRevisionFor()).toBe(root)
    handleEvent('skill.changed', '{"scope":"PUBLIC","agentId":null}')
    await vi.advanceTimersByTimeAsync(160)
    expect(skillRevisionFor('a')).toBe(a+2)
    expect(skillRevisionFor('b')).toBe(b+1)
  })
  it('日志事件仅提示拉取，不采用推送的内容、状态和游标', () => {
    const revision = store.skillLog.revision
    handleEvent('skill.execution.log', '{"agentId":"a","executionId":"e","nextCursor":200,"status":"SUCCEEDED","text":"discard"}')
    expect(store.skillLog).toEqual({ agentId:'a', id:'e', revision:revision+1 })
  })
  it('明确缺少能力路由才退回旧版，服务失败和异常响应保留重试状态', async () => {
    vi.spyOn(console,'error').mockImplementation(() => {})
    const caps = { apiVersion:7, runtimes:[], scriptIsolationAvailable:false,
      limits:{ maxSelected:5, maxFiles:100, maxSkillBytes:50000, maxTextBytes:1000, maxScanItems:100 } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(caps))
      .mockResolvedValueOnce(Response.json({code:'SKILL_NOT_FOUND'}, {status:404}))
      .mockResolvedValueOnce(Response.json({}, {status:503}))
      .mockResolvedValueOnce(Response.json({apiVersion:8}))
      .mockResolvedValueOnce(new Response(null,{status:404})))
    await detectP7()
    expect(store.p7).toBe(true)
    for (let i=0; i<3; i++) {
      await detectP7()
      expect(store.p7).toBeNull()
      expect(store.skillError).toBeTruthy()
    }
    await detectP7()
    expect(store.p7).toBe(false)
    expect(store.skillCapabilities).toBeUndefined()
  })
})
