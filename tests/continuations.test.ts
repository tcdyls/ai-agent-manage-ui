import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { origin } from '../src/api'
import type { ArtifactInfo } from '../src/approvals'
import type { Checkpoint } from '../src/checkpoints'
import {
  confirmContinuation, continuationError, continuationOptions, listContinuations, previewContinuation,
  type ContinuationDraft, type ContinuationItem, type ContinuationPreview,
} from '../src/continuations'
import type { Task } from '../src/types'

const task: Task = {
  id: '0001', agentId: 'writer', conversationId: 'old', goal: '草拟初稿', progress: '已定标题', status: 'FAILED',
  sourceType: 'USER', errorCode: 'RESUME_FAILED', createdAt: 1, startedAt: 1, finishedAt: 2,
  turnId: null, reviewedAt: null, restartPaused: false, reviewResult: null,
}
const scope = { agentId: task.agentId, taskId: task.id }
const file: ArtifactInfo = {
  ...scope, id: 'file-A', integrity: 'VERIFIED', conversationId: 'old', approvalId: 'approved',
  fileName: '初稿.md', createdAt: 1, sha256: 'file-digest', sizeBytes: 3, relativePath: 'dir/初稿.md',
}
const cp: Checkpoint = {
  ...scope, progress: task.progress, goal: task.goal, nextStep: '开始撰写', errorCode: task.errorCode,
  completedSteps: ['比较标题'], pendingDecisions: [], checkpointTaskId: 'previous', updatedAt: 2, artifacts: [file],
}
const draft: ContinuationDraft = {
  instruction: '续写', include: ['PROGRESS', 'NEXT_STEP'], delivery: { deliveryType: 'TEXT', fileName: '' },
}
async function makePreview(content = JSON.stringify({ progress: cp.progress, nextStep: cp.nextStep })) {
  const bytes = new TextEncoder().encode(content)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const result: ContinuationPreview = {
    continuationId: '9007199254740993', agentId: task.agentId, sourceTaskId: task.id, sourceTaskStatus: task.status,
    instruction: draft.instruction, include: draft.include, artifactId: null, deliveryType: 'TEXT', fileName: null,
    impact: '创建新会话', createdAt: Date.now(), expiresAt: Date.now() + 300000, content, sizeBytes: bytes.length,
    sha256: Array.from(digest, n => n.toString(16).padStart(2, '0')).join(''),
  }
  return result
}
function record(item: ContinuationPreview): ContinuationItem {
  return {
    id: item.continuationId, sourceTaskId: item.sourceTaskId, agentId: item.agentId, instruction: item.instruction,
    sha256: item.sha256, createdAt: item.createdAt, confirmedAt: Date.now(), artifactId: item.artifactId,
    deliveryType: item.deliveryType, fileName: item.fileName, targetTaskId: '0002', targetTaskStatus: 'QUEUED',
    targetConversationId: 'independent',
  }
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

describe('同角色续接材料', () => {
  it('空材料和旧任务文件不展示，未核验的文件不能选', () => {
    const options = continuationOptions({ ...cp, artifacts: [{ ...file, taskId: 'previous' }] })
    expect(options.map(option => option.key)).toEqual(['GOAL', 'PROGRESS', 'COMPLETED_STEPS', 'NEXT_STEP'])
    for (const integrity of ['MISSING', 'MODIFIED', 'UNAVAILABLE'] as const) {
      const damaged = { ...cp, artifacts: [{ ...file, integrity }] }
      expect(continuationOptions(damaged).find(o => o.key === 'ARTIFACT')?.disabled).toBe(true)
      expect(continuationError(damaged, { ...draft, include: ['ARTIFACT'] })).toContain('不可用')
    }
  })

  it('限制选择范围，指令和材料 JSON 包含转义及 UTF-16 长度', () => {
    expect(continuationError(cp, { ...draft, instruction: '\t' })).toContain('指令')
    expect(continuationError(cp, { ...draft, include: [] })).not.toBe('')
    expect(continuationError(cp, { ...draft, include: ['GOAL', 'GOAL'] })).not.toBe('')
    expect(continuationError(cp, { ...draft, include: ['PENDING_DECISIONS'] })).not.toBe('')
    const progress = '🌳\n"'
    const instruction = 'x'.repeat(32000 - JSON.stringify({ progress }).length)
    const data: ContinuationDraft = { ...draft, instruction, include: ['PROGRESS'] }
    expect(continuationError({ ...cp, progress }, data)).toBe('')
    expect(continuationError({ ...cp, progress }, { ...data, instruction: instruction + 'x' })).toContain('32000')
    expect(continuationError(cp, { ...draft, delivery: { deliveryType: 'TEXT_FILE', fileName: 'x/y.txt' } })).not.toBe('')
  })

  it('预览只发勾选项及指令，按原始字符串核验，逐项显示所选字段', async () => {
    const item = await makePreview('{ "progress": "已定标题", "nextStep": "开始撰写" }')
    request.mockResolvedValueOnce(response(item))
    const result = await previewContinuation(task, cp, draft)
    expect(result.parts.map(p => p.value)).toEqual([cp.progress, cp.nextStep])
    expect(request).toHaveBeenCalledWith(origin + '/api/tasks/0001/continuation-preview', expect.objectContaining({
      method: 'POST', headers: { 'X-Agent-Id': 'writer', 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: draft.instruction, include: draft.include }),
    }))
  })

  it('只提交核验产物 ID 与目标文件要求，正文由后端返回', async () => {
    const delivery = { deliveryType: 'MARKDOWN_FILE', fileName: '续稿.md' } as const
    const input: ContinuationDraft = { ...draft, include: ['ARTIFACT'], delivery }
    const item = { ...await makePreview('{"artifact":"树"}'), include: input.include, artifactId: file.id, ...delivery }
    request.mockResolvedValueOnce(response(item))
    const result = await previewContinuation(task, cp, input)
    expect(result.parts[0].value).toBe('树')
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({
      instruction: draft.instruction, include: input.include, artifactId: file.id, ...delivery,
    })
  })

  it('拦截不匹配的任务、指令、材料、正文摘要或字节数', async () => {
    const item = await makePreview()
    for (const change of [
      { agentId: 'wrong' }, { sourceTaskId: 'other' }, { instruction: '另一条指令' }, { include: ['GOAL'] },
      { sha256: 'wrong' }, { sizeBytes: 1 }, await makePreview('{"progress":"变化","nextStep":"开始撰写"}'),
      await makePreview('{"progress":"已定标题","nextStep":"开始撰写","goal":"不该出现"}'),
    ]) {
      request.mockResolvedValueOnce(response({ ...item, ...change }))
      await expect(previewContinuation(task, cp, draft)).rejects.toThrow()
    }
  })
})

describe('续接确认与定位', () => {
  it('过期时本地拦截，服务端拒绝旧进度时不重放确认', async () => {
    const item = await makePreview()
    await expect(confirmContinuation({ ...item, expiresAt: Date.now() })).rejects.toThrow('过期')
    expect(request).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(response({ code: 'CONTINUATION_PREVIEW_INVALID', message: '预览失效' }, 409))
    await expect(confirmContinuation(item)).rejects.toMatchObject({ status: 409, code: 'CONTINUATION_PREVIEW_INVALID' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('确认只传预览编号，目标会话沿用同一智能体，双向记录使用各自任务 ID', async () => {
    const item = await makePreview()
    const entry = record(item)
    request.mockResolvedValueOnce(response(entry))
    expect(await confirmContinuation(item)).toEqual(entry)
    expect(request).toHaveBeenCalledWith(origin + '/api/tasks/0001/continuations', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ continuationId: item.continuationId }),
      headers: { 'X-Agent-Id': scope.agentId, 'Content-Type': 'application/json' },
    }))
    for (const taskId of [entry.sourceTaskId, entry.targetTaskId]) {
      request.mockResolvedValueOnce(response({ items: [entry], page: 1, pageSize: 20, total: 1 }))
      const page = await listContinuations({ agentId: entry.agentId, taskId }, 1, entry.id)
      expect(page.items).toEqual([entry])
      expect(request).toHaveBeenLastCalledWith(origin + '/api/tasks/' + taskId + '/continuations?page=1&pageSize=20',
        expect.objectContaining({ method: 'GET', headers: { 'X-Agent-Id': scope.agentId } }))
    }
  })

  it('按原编号跨页只读查找，拒绝其他角色和无关任务的记录', async () => {
    const entry = record(await makePreview())
    request.mockResolvedValueOnce(response({ items: [{ ...entry, id: 'other' }], page: 1, pageSize: 20, total: 21 }))
      .mockResolvedValueOnce(response({ items: [entry], page: 2, pageSize: 20, total: 21 }))
    expect((await listContinuations(scope, 1, entry.id)).page).toBe(2)
    for (const change of [{ agentId: 'wrong' }, { sourceTaskId: 'other-task' }]) {
      request.mockResolvedValueOnce(response({ items: [{ ...entry, ...change }], page: 1, pageSize: 20, total: 1 }))
      await expect(listContinuations(scope, 1)).rejects.toThrow('不一致')
    }
    expect(request.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
  })
})
