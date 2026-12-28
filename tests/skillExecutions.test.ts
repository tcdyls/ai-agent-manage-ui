import { afterEach, describe, expect, it, vi } from 'vitest'
import { readLogPage } from '../src/commands'
import { downloadOutput, getSkillExecution, scriptSucceeded, skillExecutionPath, skillExecutions, type SkillExecution } from '../src/skillExecutions'

const execution: SkillExecution = {
  id: 'run/1', agentId: 'a', taskId: 't', projectId: null, approvalId: 'ap', skillId: 's', skillVersion: 3,
  status: 'SUCCEEDED', exitCode: 0, startedAt: 1, finishedAt: 1000, errorCode: null, summary: '已生成周报',
  outputs: [{ id: 'f/1', name: 'weekly.md', sizeBytes: 4, sha256: 'a'.repeat(64), verified: true }],
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('独立脚本执行记录', () => {
  it('执行、补读和取消使用脚本资源与原角色头，无命令或任务中断请求', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ...execution, status: 'RUNNING' }))
      .mockResolvedValueOnce(Response.json({ text: '中', nextCursor: 3, hasMore: false, truncated: false }))
      .mockResolvedValueOnce(Response.json({ text: '文', nextCursor: 6, hasMore: false, truncated: true }))
      .mockResolvedValueOnce(Response.json({ ...execution, status: 'CANCELLING' }))
    vi.stubGlobal('fetch', request)
    const path = skillExecutionPath(execution.id)
    expect((await getSkillExecution('a', execution.id)).status).toBe('RUNNING')
    const first = await readLogPage('a', path, 0)
    const last = await readLogPage('a', path, first.nextCursor)
    expect(first.text + last.text).toBe('中文')
    expect(last.truncated).toBe(true)
    expect((await getSkillExecution('a', execution.id, true)).status).toBe('CANCELLING')
    for (const [url, options] of request.mock.calls) {
      expect(url).toContain('/api/skill-executions/run%2F1')
      expect(options.headers).toEqual({ 'X-Agent-Id': 'a' })
    }
    expect(request.mock.calls[2][0]).toContain('/logs?cursor=3&limit=65536')
    expect(request.mock.calls[3][0]).toContain('/cancel')
    expect(request.mock.calls[3][1]).toMatchObject({ method: 'POST', body: undefined })
  })

  it('历史、详情分别核对任务与智能体，跨角色内容不展示', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json(execution))
      .mockResolvedValueOnce(Response.json({ items: [execution] }))
    vi.stubGlobal('fetch', request)
    await expect(getSkillExecution('b', execution.id)).rejects.toThrow('不一致')
    await expect(skillExecutions('a', 'other', 2)).rejects.toThrow('不一致')
    expect(request.mock.calls[1][0]).toContain('/api/skill-executions?taskId=other&page=2&pageSize=20')
  })

  it('按技能与状态筛选时省略空任务条件', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ items: [execution] }))
    vi.stubGlobal('fetch', request)
    await skillExecutions('a', '', 3, 'SUCCEEDED', 's')
    expect(request.mock.calls[0][0]).toContain('/api/skill-executions?status=SUCCEEDED&skillId=s&page=3&pageSize=20')
  })

  it('失败、超时、取消、待核对或任一文件未核验均不可下载，成功也要核对服务返回值', async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response('abc'))
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.stubGlobal('fetch', request)
    expect(scriptSucceeded(execution)).toBe(true)
    for (const status of ['FAILED', 'TIMED_OUT', 'CANCELLED', 'PENDING_REVIEW', 'RUNNING', 'CANCELLING', 'QUEUED'] as const) {
      await expect(downloadOutput({ ...execution, status }, 'f/1')).rejects.toThrow('核验')
    }
    expect(scriptSucceeded({ ...execution, exitCode: 1 })).toBe(false)
    expect(scriptSucceeded({ ...execution, outputs: [{ ...execution.outputs[0], verified: false }] })).toBe(false)
    await expect(downloadOutput(execution, 'unknown')).rejects.toThrow('核验')
    expect(request).not.toHaveBeenCalled()
    await expect(downloadOutput(execution, 'f/1')).rejects.toThrow('大小已变化')
    expect(request.mock.calls[0][0]).toContain('/api/skill-executions/run%2F1/outputs/f%2F1')
  })
})
