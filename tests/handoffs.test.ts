import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { origin } from '../src/api'
import {
  confirmHandoff, getHandoff, handoffError, listHandoffs, previewHandoff,
  type HandoffDetail, type HandoffDraft, type HandoffPreview,
} from '../src/handoffs'
import type { Task } from '../src/types'

const agents = [{ id: 'A', enabled: true }, { id: 'B', enabled: true }, { id: 'C', enabled: false }]
const task: Task = {
  id: '001', agentId: 'A', conversationId: 'original', goal: '仅保留在原会话', progress: '不要交接',
  artifactId: 'file', status: 'COMPLETED', errorCode: null, turnId: null, createdAt: 1, startedAt: 1,
  finishedAt: 2, restartPaused: false, reviewResult: null, reviewedAt: null,
}
const draft: HandoffDraft = {
  targetAgentId: 'B', instruction: '设计封面', handoffType: 'SUMMARY', summary: ' 夏天\n',
  delivery: { deliveryType: 'TEXT', fileName: '' },
}
const preview: HandoffPreview = {
  handoffId: '9007199254740993', sourceAgentId: 'A', sourceTaskId: '001', targetAgentId: 'B',
  instruction: draft.instruction, handoffType: 'SUMMARY', content: draft.summary, sha256: 'digest', sizeBytes: 8,
  artifactId: null, deliveryType: 'TEXT', fileName: null, impact: '将创建独立任务',
  createdAt: Date.now(), expiresAt: Date.now() + 300000,
}
const detail: HandoffDetail = {
  ...preview, id: preview.handoffId, targetTaskId: '002', targetConversationId: 'new',
  targetTaskStatus: 'QUEUED', confirmedAt: 3,
}
const request = vi.fn<typeof fetch>()
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
beforeEach(() => {
  vi.stubGlobal('fetch', request)
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  request.mockReset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('交接预览', () => {
  it('要求源任务完成且交接双方启用、不同，预览不要求模型就绪', () => {
    expect(handoffError(task, draft, agents)).toBe('')
    expect(handoffError({ ...task, status: 'SAVING' }, draft, agents)).toContain('已完成')
    expect(handoffError(task, draft, agents.slice(1))).toContain('来源')
    for (const targetAgentId of ['A', 'C', '']) {
      expect(handoffError(task, { ...draft, targetAgentId }, agents)).not.toBe('')
    }
  })

  it('按 UTF-16 计入指令和摘要，目标文件名沿用交付规则', () => {
    const limit = { ...draft, instruction: '春风', summary: '🌳'.repeat(15999) }
    expect(handoffError(task, limit, agents)).toBe('')
    expect(handoffError(task, { ...limit, instruction: '春风来' }, agents)).toContain('32000')
    expect(handoffError(task, { ...draft, instruction: ' ' }, agents)).toContain('指令')
    expect(handoffError(task, { ...draft, summary: '\t' }, agents)).toContain('摘要')
    const file = { ...draft, handoffType: 'ARTIFACT' } as const
    expect(handoffError({ ...task, artifactId: null }, file, agents)).toContain('产物')
    expect(handoffError(task, { ...file, delivery: { deliveryType: 'TEXT_FILE', fileName: 'CON.txt' } }, agents)).not.toBe('')
  })

  it('摘要模式只传用户填写的原文，省略产物、源会话、任务进度和默认文件名', async () => {
    request.mockResolvedValueOnce(response(preview))
    expect(await previewHandoff(task, draft)).toEqual(preview)
    const [url, init] = request.mock.calls[0]
    expect(url).toBe(origin + '/api/tasks/001/handoff-preview')
    expect(init).toMatchObject({ method: 'POST', headers: { 'X-Agent-Id': 'A' } })
    expect(JSON.parse(String(init?.body))).toEqual({
      targetAgentId: 'B', instruction: draft.instruction, handoffType: 'SUMMARY', summary: draft.summary,
    })
  })

  it('产物模式只传源任务的文件 ID，校验后端返回的材料与目标范围', async () => {
    const delivery = { deliveryType: 'MARKDOWN_FILE', fileName: '封面.md' } as const
    const file = { ...draft, handoffType: 'ARTIFACT', delivery } as const
    const viewed = { ...preview, ...delivery, handoffType: 'ARTIFACT', artifactId: 'file', content: '# 正文' }
    request.mockResolvedValueOnce(response(viewed))
    expect(await previewHandoff(task, file)).toEqual(viewed)
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      targetAgentId: 'B', instruction: draft.instruction, handoffType: 'ARTIFACT', artifactId: 'file', ...delivery,
    })
    for (const change of [{ artifactId: 'other' }, { targetAgentId: 'other' }, { fileName: '另一份.md' }]) {
      request.mockResolvedValueOnce(response({ ...viewed, ...change }))
      await expect(previewHandoff(task, file)).rejects.toThrow('不一致')
    }
  })
})

describe('交接确认与历史', () => {
  it('本地过期不提交，服务端预览冲突不会自动重发或创建新预览', async () => {
    await expect(confirmHandoff({ ...preview, expiresAt: Date.now() })).rejects.toThrow('过期')
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(response({ code: 'HANDOFF_PREVIEW_INVALID', message: '预览失效' }, 409))
    await expect(confirmHandoff(preview)).rejects.toMatchObject({ status: 409, code: 'HANDOFF_PREVIEW_INVALID' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('仅以源任务、源智能体与已看过的预览编号确认，返回新任务状态', async () => {
    request.mockResolvedValueOnce(response(detail))
    expect(await confirmHandoff(preview)).toEqual(detail)
    expect(request).toHaveBeenCalledWith(origin + '/api/tasks/001/handoffs', expect.objectContaining({
      method: 'POST', headers: { 'X-Agent-Id': 'A', 'Content-Type': 'application/json' },
      body: JSON.stringify({ handoffId: preview.handoffId }),
    }))
  })

  it('全局列表按双方筛选，收发历史按任务角色查且不透传全局筛选', async () => {
    request.mockImplementation(async () => response({ items: [], page: 1, pageSize: 20, total: 0 }))
    await listHandoffs(1, 'A', 'B')
    await listHandoffs(2, 'A', 'B', { agentId: 'B', taskId: '002' })
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      origin + '/api/handoffs?page=1&pageSize=20&sourceAgentId=A&targetAgentId=B',
      origin + '/api/tasks/002/handoffs?page=2&pageSize=20',
    ])
    expect(request.mock.calls[0][1]?.headers).toEqual({})
    expect(request.mock.calls[1][1]?.headers).toEqual({ 'X-Agent-Id': 'B' })
  })

  it('一方删除后另一方仍可查看交接快照，不使用已删除角色或第三方身份', async () => {
    const visible = { ...detail, sourceAgentId: null, sourceTaskId: null, artifactId: null }
    request.mockImplementation(async () => response(visible))
    expect(await getHandoff('B', detail.id)).toEqual(visible)
    expect(request).toHaveBeenCalledWith(origin + '/api/handoffs/' + detail.id, expect.objectContaining({
      method: 'GET', headers: { 'X-Agent-Id': 'B' },
    }))
    await expect(getHandoff('C', detail.id)).rejects.toThrow('不一致')
  })
})
