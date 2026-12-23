import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { origin } from '../src/api'
import {
  adviceCanBeRecorded, confirmExperience, deleteExperience, draftBody, experienceDetail,
  getExperience, listExperiences, sameExperience, saveExperience, sourceProblem, type Experience,
} from '../src/experiences'
import type { Advice } from '../src/monitor'
import type { Task } from '../src/types'

const draft = { adoption: 'PARTIALLY_ADOPTED', actualResult: '部分达成', conclusion: '预留返程时间' } as const
const item: Experience = {
  ...draft, agentId: 'writer', sourceTaskId: 't1', id: 'x1', adviceId: 'a1', status: 'DRAFT', version: 1,
  createdAt: 10, updatedAt: 10, confirmedAt: null,
}
const task = { id: 't1', agentId: 'writer', sourceType: 'MONITOR', sourceId: 'a1', status: 'COMPLETED' } as Task
const advice = {
  id: 'a1', agentId: 'writer', taskId: 't1', status: 'VALID', errorCode: null,
  summary: '粮食不足', reason: '剩余两份', recommendation: '及时补给', alternative: '返回营地',
} as Advice

describe('经验来源资格', () => {
  it('仅完成任务允许写入，普通任务的续接来源标识不会被当作建议', () => {
    expect(sourceProblem({ ...task, sourceType: 'USER', sourceId: 'continuation' })).toBe('')
    expect(sourceProblem({ ...task, sourceType: 'HANDOFF' })).toBe('')
    expect(sourceProblem({ ...task, status: 'RUNNING' }, advice)).toContain('已完成')
    expect(sourceProblem(task)).toContain('不可用')
    expect(sourceProblem(task, { ...advice, taskId: 't2' })).toContain('不匹配')
    expect(sourceProblem(task, { ...advice, agentId: 'designer' })).toContain('不匹配')
  })

  it('曾经有效的过期建议可以复盘，生成前失效、失败或缺失正文时不能记录', () => {
    expect(sourceProblem(task, advice)).toBe('')
    const expired = { ...advice, status: 'EXPIRED', expiredAt: null } as const
    expect(sourceProblem(task, expired)).toBe('')
    expect(adviceCanBeRecorded({ ...expired, expiredAt: 200, summary: null })).toBe(false)
    expect(adviceCanBeRecorded({ ...expired, recommendation: ' ' })).toBe(false)
    expect(adviceCanBeRecorded({ ...expired, errorCode: 'INVALID_ADVICE' })).toBe(false)
    expect(adviceCanBeRecorded({ ...advice, status: 'FAILED' })).toBe(false)
    expect(adviceCanBeRecorded({ ...advice, taskId: null })).toBe(false)
  })
})

describe('经验草稿与版本核对', () => {
  it('新建只提交采纳、结果和结论，修改携带原记录标识与数值版本', () => {
    expect(draftBody(item)).toEqual(draft)
    expect(draftBody(item, item)).toEqual({ ...draft, experienceId: 'x1', version: 1 })
    expect(() => draftBody({ ...draft, conclusion: '  ' })).toThrow('实际结果')
    expect(() => draftBody({ ...draft, actualResult: 'x'.repeat(1001) })).toThrow('1000')
    expect(() => draftBody(draft, { ...item, version: 1.2 })).toThrow('版本')
  })

  it('确认不递增版本，跨窗口删除重建可能复用版本，两者都需要用户核对', () => {
    expect(sameExperience(item, { ...item })).toBe(true)
    expect(sameExperience(item, { ...item, status: 'CONFIRMED' })).toBe(false)
    expect(sameExperience(item, { ...item, version: 2 })).toBe(false)
    expect(sameExperience(item, { ...item, id: 'x2' })).toBe(false)
    expect(sameExperience(item, undefined)).toBe(false)
    expect(sameExperience(undefined, item)).toBe(false)
  })
})

describe('按任务归属操作经验', () => {
  const request = vi.fn<typeof fetch>()
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const path = origin + '/api/tasks/t1/experience'
  beforeEach(() => {
    vi.stubGlobal('fetch', request)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    request.mockReset()
  })

  it('列表按角色路径分页且无角色头，记录写入与确认都绑定来源任务', async () => {
    request.mockResolvedValueOnce(json({ items: [item], total: 21, page: 2, pageSize: 20 }))
      .mockResolvedValueOnce(json(item)).mockResolvedValueOnce(json({ ...item, status: 'CONFIRMED' }))
    await listExperiences('writer', 'DRAFT', 2)
    await saveExperience('writer', 't1', draft)
    await confirmExperience(item)
    expect(request).toHaveBeenNthCalledWith(1, origin + '/api/agents/writer/experiences?status=DRAFT&page=2&pageSize=20',
      expect.objectContaining({ headers: {}, method: 'GET' }))
    const headers = { 'Content-Type': 'application/json', 'X-Agent-Id': 'writer' }
    expect(request).toHaveBeenNthCalledWith(2, path, expect.objectContaining({ method: 'PUT', headers, body: JSON.stringify(draft) }))
    expect(request).toHaveBeenNthCalledWith(3, path + '/confirm', expect.objectContaining({
      method: 'POST', headers, body: JSON.stringify({ experienceId: 'x1', version: 1 }),
    }))
  })

  it('只有经验不存在返回空值，任务缺失与来源不一致不能进入空表单', async () => {
    request.mockResolvedValueOnce(json({ code: 'EXPERIENCE_NOT_FOUND' }, 404))
      .mockResolvedValueOnce(json({ code: 'TASK_NOT_FOUND' }, 404))
      .mockResolvedValueOnce(json({ ...item, agentId: 'another' }))
    expect(await getExperience('writer', 't1')).toBeUndefined()
    await expect(getExperience('writer', 't1')).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' })
    await expect(getExperience('writer', 't1')).rejects.toThrow('归属')
  })

  it('建议不可见后仍展示原记录，允许用户删除，204 不解析正文', async () => {
    request.mockResolvedValueOnce(json(task)).mockResolvedValueOnce(json(item))
      .mockResolvedValueOnce(json({ code: 'MONITOR_ADVICE_NOT_FOUND' }, 404))
      .mockResolvedValueOnce(json(item)).mockResolvedValueOnce(new Response(null, { status: 204 }))
    const data = await experienceDetail('writer', 't1')
    expect(data.item).toEqual(item)
    expect(data.problem).toContain('不可用')
    expect(request.mock.calls[2][0]).toBe(origin + '/api/monitor-advices/a1')
    await deleteExperience(item)
    expect(request).toHaveBeenLastCalledWith(path, expect.objectContaining({
      method: 'DELETE', headers: { 'X-Agent-Id': 'writer' }, body: undefined,
    }))
  })

  it('旧版本保存失败不会重试，删除前发现重建时不发送 DELETE', async () => {
    request.mockResolvedValueOnce(json({ code: 'EXPERIENCE_VERSION_CONFLICT' }, 409))
      .mockResolvedValueOnce(json({ ...item, id: 'new' }))
    await expect(saveExperience('writer', 't1', draft, item)).rejects.toMatchObject({ code: 'EXPERIENCE_VERSION_CONFLICT' })
    await expect(deleteExperience(item)).rejects.toThrow('重新核对')
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['PUT', 'GET'])
  })
})
