import { afterEach, describe, expect, it, vi } from 'vitest'
import { canContinue, checkpointDraft, checkpointError, getCheckpoint, sameSteps, saveCheckpoint } from '../src/checkpoints'
import { sourceLabel } from '../src/tasks'
import type { TaskStatus } from '../src/types'

describe('分项进度和任务来源', () => {
  afterEach(() => vi.unstubAllGlobals())
  const earlier = {
    taskId: 'new', agentId: 'writer', checkpointTaskId: 'old', updatedAt: 1, progress: '已开始', artifacts: [],
    completedSteps: ['收集'], pendingDecisions: ['哪一组？'], nextStep: '校对',
  }
  it('编辑沿用记录时不改变来源，清空也完整提交三项', async () => {
    const form = checkpointDraft(earlier)
    expect(sameSteps(form, earlier)).toBe(true)
    form.completedSteps.push('复核')
    expect(sameSteps(form, earlier)).toBe(false)
    expect(earlier.completedSteps).toEqual(['收集'])
    const fetch = vi.fn().mockResolvedValue(Response.json(earlier))
    vi.stubGlobal('fetch', fetch)
    await saveCheckpoint('writer', 'new', { ...earlier, ...checkpointDraft() })
    const [url, options] = fetch.mock.calls[0]
    expect(url).toMatch(/\/api\/tasks\/new\/checkpoint$/)
    expect(options.method).toBe('PUT')
    expect(options.headers['X-Agent-Id']).toBe('writer')
    expect(JSON.parse(options.body)).toEqual({ completedSteps: [], pendingDecisions: [], nextStep: '' })
  })
  it('校验条数、空白项和单项长度，保留合法的空进度', () => {
    expect(checkpointError(checkpointDraft())).toBe('')
    const max = { ...earlier, completedSteps: Array(20).fill('文'.repeat(500)), nextStep: '字'.repeat(2000) }
    expect(checkpointError(max)).toBe('')
    expect(checkpointError({ ...max, completedSteps: [...max.completedSteps, '多一项'] })).toBeTruthy()
    expect(checkpointError({ ...max, pendingDecisions: ['  '] })).toBeTruthy()
    expect(checkpointError({ ...max, pendingDecisions: ['文'.repeat(501)] })).toBeTruthy()
    expect(checkpointError({ ...max, nextStep: max.nextStep + '字' })).toBeTruthy()
  })
  it('步骤可沿用，产物必须属于当前助手和任务', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(earlier))
      .mockResolvedValueOnce(Response.json({ ...earlier, artifacts: [{ agentId: 'writer', taskId: 'old' }] }))
      .mockResolvedValueOnce(Response.json({ ...earlier, agentId: 'other' })))
    await expect(getCheckpoint('writer', 'new')).resolves.toEqual(earlier)
    await expect(getCheckpoint('writer', 'new')).rejects.toThrow('归属')
    await expect(getCheckpoint('writer', 'new')).rejects.toThrow('归属')
  })
  it('仅 USER 且带来源 ID 时标记同助手续接', () => {
    expect(sourceLabel({ sourceType: 'USER', sourceId: 'r' })).toBe('同助手续接')
    expect(sourceLabel({ sourceType: 'USER', sourceId: null })).toBe('')
    expect(sourceLabel({ sourceType: 'HANDOFF', sourceId: 'r' })).toBe('角色交接')
    expect(sourceLabel({ sourceType: 'MONITOR', sourceId: 'r' })).toBe('监控分析')
  })
  it('仅完成、失败或中断的非监控任务允许续接', () => {
    for (const status of ['COMPLETED', 'FAILED', 'INTERRUPTED'] as const) {
      expect(canContinue({ status, sourceType: 'USER' })).toBe(true)
      expect(canContinue({ status, sourceType: 'HANDOFF' })).toBe(true)
      expect(canContinue({ status, sourceType: 'MONITOR' })).toBe(false)
    }
    const blocked: TaskStatus[] = ['QUEUED', 'RUNNING', 'INTERRUPTING', 'PENDING_REVIEW', 'CANCELLED', 'WAITING_APPROVAL', 'SAVING']
    for (const status of blocked) expect(canContinue({ status })).toBe(false)
  })
})
