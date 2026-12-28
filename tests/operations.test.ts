import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalItem } from '../src/approvals'
import { continuable, continueTask, getChanges, getSteps, sameContinuation, type Step } from '../src/operations'
import type { Task } from '../src/types'

const original: Task = {
  agentId: 'writer', conversationId: 'chat', id: 'project/task', status: 'COMPLETED', projectId: 'demo',
  deliveryType: 'TEXT', model: 'model-a', reasoningEffort: 'high', approvalId: 'approval-1', turnId: 'turn-1',
  goal: '核对项目', progress: '', errorCode: null, restartPaused: false, createdAt: 1, startedAt: 2, finishedAt: 6,
  reviewedAt: null, reviewResult: null,
}
const first: Step = {
  taskId: original.id, stepNo: 1, approvalId: 'approval-1', kind: 'PROJECT_COMMAND', status: 'COMPLETED',
  autoContinue: false, continued: false, summary: '检查通过', errorCode: null, createdAt: 3, finishedAt: 6,
  executionId: 'execution-1',
}
const approval: ApprovalItem = {
  id: first.approvalId, taskId: original.id, agentId: 'writer', conversationId: 'chat', version: 1,
  status: 'APPROVED', taskStatus: 'COMPLETED', deliveryType: 'PROJECT_COMMAND', fileName: 'git status',
  sizeBytes: 8, sha256: 'digest', createdAt: 3, decidedAt: 4,
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('项目步骤继续', () => {
  it('仅成功且未消费的脚本能在无项目会话继续，修改建议与未知步骤不能继续', () => {
    const task = { ...original, projectId: null }
    const step = { ...first, kind: 'SKILL_SCRIPT', stepNo: 3 }
    const reviewed = { ...approval, deliveryType: 'SKILL_SCRIPT' } as const
    expect(continuable(task, [step])).toBe(true)
    expect(sameContinuation(task, step, task, [step], reviewed)).toBe(true)
    expect(continuable(task, [{ ...step, continued: true }])).toBe(false)
    expect(continuable(task, [{ ...step, executionId: null }])).toBe(false)
    expect(continuable(original, [{ ...step, kind: 'SKILL_CHANGE' }])).toBe(false)
    expect(continuable(original, [{ ...step, kind: 'UNKNOWN' }])).toBe(false)
    expect(continuable({ ...task, status: 'FAILED' }, [{ ...step, status: 'FAILED', errorCode: 'COMMAND_FAILED' }])).toBe(false)
    expect(continuable({ ...task, errorCode: 'SKILL_EXECUTION_UNCERTAIN' }, [step])).toBe(false)
  })

  it('仅允许最后一个未消费的模型步骤，达到自动继续上限仍可手动继续', () => {
    expect(continuable(original, [first])).toBe(true)
    expect(continuable(original, [{ ...first, autoContinue: true }])).toBe(true)
    expect(continuable(original, [])).toBe(false)
    expect(continuable(original, [{ ...first, continued: true }])).toBe(false)
    expect(continuable(original, [first, { ...first, approvalId: 'next', stepNo: 2 }])).toBe(false)
    expect(continuable({ ...original, model: null }, [first])).toBe(false)
    expect(continuable({ ...original, projectId: null }, [first])).toBe(false)
    expect(continuable({ ...original, deliveryType: 'TEXT_FILE' }, [first])).toBe(false)
    expect(continuable(original, [{ ...first, kind: 'PROJECT_FILE_BATCH', executionId: null }])).toBe(true)
  })

  it('失败仅允许命令返回 COMMAND_FAILED，超时、中断、待核对和拒绝都不能继续', () => {
    const task = { ...original, status: 'FAILED', errorCode: 'COMMAND_FAILED' } as const
    const failed = { ...first, status: 'FAILED', errorCode: 'COMMAND_FAILED' } as const
    expect(continuable(task, [failed])).toBe(true)
    expect(continuable(task, [{ ...failed, kind: 'PROJECT_FILE' }])).toBe(false)
    expect(continuable(task, [{ ...failed, executionId: null }])).toBe(false)
    for (const errorCode of ['COMMAND_TIMEOUT', 'COMMAND_UNCERTAIN', 'SERVICE_RESTART', 'COMMAND_CHANGED']) {
      expect(continuable(task, [{ ...failed, errorCode }])).toBe(false)
    }
    for (const status of ['PENDING_REVIEW', 'REJECTED', 'CANCELLED', 'RUNNING', 'PENDING'] as const) {
      expect(continuable(original, [{ ...first, status }])).toBe(false)
    }
  })

  it('二次确认绑定原会话、项目、模型、审批和执行，不能改为自动继续另一窗口的新步骤', () => {
    expect(sameContinuation(original, first, original, [first], approval)).toBe(true)
    for (const changed of [{ model: 'other' }, { projectId: 'other' }, { conversationId: 'other' },
      { reasoningEffort: 'low' }, { agentId: 'other' }]) {
      expect(sameContinuation(original, first, { ...original, ...changed }, [first], approval)).toBe(false)
    }
    expect(sameContinuation(original, first, original, [first], { ...approval, status: 'REJECTED' })).toBe(false)
    expect(sameContinuation(original, first, original, [{ ...first, executionId: 'other' }], approval)).toBe(false)
    const next = { ...first, approvalId: 'approval-2', stepNo: 2 }
    expect(sameContinuation(original, first, { ...original, approvalId: next.approvalId }, [first, next],
      { ...approval, id: next.approvalId, version: next.stepNo })).toBe(false)
  })

  it('读取步骤和逐项记录携带所属角色，拒绝混入其他任务的步骤', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json([first]))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json([{ ...first, taskId: 'other' }]))
    vi.stubGlobal('fetch', request)
    expect(await getSteps('writer', original.id)).toEqual([first])
    expect(await getChanges('writer', original.id)).toEqual([])
    await expect(getSteps('writer', original.id)).rejects.toThrow('步骤与任务不匹配')
    expect(request.mock.calls[0][0]).toContain('/api/tasks/project%2Ftask/operations')
    expect(request.mock.calls[1][0]).toContain('/api/tasks/project%2Ftask/changes')
    for (const [, init] of request.mock.calls) expect(init?.headers).toMatchObject({ 'X-Agent-Id': 'writer' })
  })

  it('继续只提交已确认的审批 ID，409 不自动重发', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      code: 'STEP_NOT_CONTINUABLE', message: '已继续',
    }, { status: 409 }))
    vi.stubGlobal('fetch', request)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(continueTask('writer', original.id, first.approvalId)).rejects.toMatchObject({
      status: 409, code: 'STEP_NOT_CONTINUABLE',
    })
    expect(request).toHaveBeenCalledTimes(1)
    const [url, options] = request.mock.calls[0]
    expect(url).toContain('/api/tasks/project%2Ftask/continue')
    expect(options).toMatchObject({
      method: 'POST', headers: { 'X-Agent-Id': 'writer' }, body: JSON.stringify({ approvalId: 'approval-1' }),
    })
  })
})
