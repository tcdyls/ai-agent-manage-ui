import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../src/api'
import { approvalOutcome, approvalQuery, approvalStep, canDecide, decisionBody, samePreview, type Approval } from '../src/approvals'
import { approvalBlock, approvalFailure, readScriptPackage, savedVersion, type ChangeApproval, type ScriptApproval } from '../src/skillApprovals'
import type { SkillCapabilities } from '../src/skills'
import type { Task } from '../src/types'
import type { Step } from '../src/operations'

const base = {
  agentId: 'writer', conversationId: 'c', taskId: 't', id: 'ap/1', version: 4, status: 'PENDING',
  taskStatus: 'WAITING_APPROVAL', fileName: '周报整理', sizeBytes: 15, sha256: 'hash', createdAt: 1, decidedAt: null,
  action: 'SKILL_CHANGE', impact: '专属', verification: '', errorCode: null, artifactId: null, operations: [],
  skillResult: null,
} as const
const task: Task = {
  id: 't', agentId: 'writer', conversationId: 'c', model: 'model', deliveryType: 'TEXT', projectId: null,
  goal: '改进周报整理', progress: '', errorCode: null, createdAt: 1, startedAt: 2, finishedAt: null,
  status: 'WAITING_APPROVAL', turnId: 'turn', restartPaused: false, reviewedAt: null, reviewResult: null, approvalId: 'ap/1',
}
const change: ChangeApproval = {
  ...base, operations: [], deliveryType: 'SKILL_CHANGE', skillScript: null,
  skillChange: {
    action: 'EDIT', name: '周报整理', scope: 'PRIVATE', skillId: 's', baseVersion: 3, reason: '整理', impact: '模板',
    enabled: true, source: 'LINKED', revision: 5, rootKey: 'root', sha256: 'b'.repeat(64), baseSha256: 'a'.repeat(64),
    effects: { affectedAgents: 1, overrides: [], fallbacks: [], writeBack: true, scripts: [] },
    writeBack: true, externalPath: 'D:/weekly',
    changes: [{ path: 'references/模板.md', changeType: 'UPDATE', binary: false, before: '旧', after: '新',
      beforeBytes: 3, afterBytes: 3, beforeSha256: null, afterSha256: null }],
  },
}
const script: ScriptApproval = {
  ...base, operations: [], action: 'SKILL_SCRIPT', deliveryType: 'SKILL_SCRIPT', skillChange: null,
  skillScript: {
    skillId: 's', skillVersion: 3, name: '周报整理', relativePath: 'scripts/格式.py', runtime: 'PYTHON', executable: 'python',
    runtimeSha256: 'c'.repeat(64),
    args: ['--format', 'a b'], inputs: [], cwd: '本次隔离目录', outputs: ['weekly.md'], packageSha256: 'a'.repeat(64),
    network: false, timeoutSeconds: 300, reason: '生成文档', impact: '仅写本次输出目录', returnToModel: '脱敏摘要',
  },
}
const caps: SkillCapabilities = {
  apiVersion: 7, scriptIsolationAvailable: true, runtimes: [{ type: 'PYTHON', available: true, reason: null }],
  limits: { maxFiles: 200, maxSkillBytes: 52428800, maxTextBytes: 131072, maxSelected: 5, maxScanItems: 100,
    previewTtlSeconds: 300, scriptTimeoutSeconds: 300, maxOutputBytes: 52428800 },
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('技能审批边界', () => {
  it('列表和统计同类型，类型未知或后端未确认时只读', () => {
    const { list, counts } = approvalQuery('', 't', 'PENDING', 2, 'SKILL_SCRIPT')
    expect(list).toContain('taskId=t&deliveryType=SKILL_SCRIPT&status=PENDING')
    expect(counts).toBe('/api/approvals/statistics?taskId=t&deliveryType=SKILL_SCRIPT')
    expect(canDecide(change, task, true)).toBe(false)
    expect(canDecide({ ...change, deliveryType: 'UNKNOWN', action: 'SAVE_TEXT_FILE' } as unknown as Approval, task, true, true)).toBe(false)
  })

  it('建议只允许专属新建和编辑，拒绝混入发布、脚本、公共或二进制变更', () => {
    expect(canDecide(change, task, true, true)).toBe(true)
    for (const patch of [{ scope: 'PUBLIC' }, { action: 'PUBLISH' }, { baseVersion: null }, { externalPath: null }, { changes: [] }]) {
      expect(canDecide({ ...change, skillChange: { ...change.skillChange, ...patch } } as ChangeApproval, task, true, true)).toBe(false)
    }
    expect(canDecide({ ...change, skillScript: script.skillScript } as unknown as Approval, task, true, true)).toBe(false)
    const file = change.skillChange.changes[0]
    const proposal = { ...change.skillChange, action: 'CREATE', enabled: true, baseVersion: null, skillId: null,
      source: 'CREATED', revision: null, rootKey: null, baseSha256: null, effects: { writeBack: false },
      writeBack: false, externalPath: null, changes: [{ ...file, path: 'SKILL.md', changeType: 'ADD', before: null }] } as const
    expect(canDecide({ ...change, skillChange: { ...proposal, changes: [...proposal.changes] } }, task, false, true)).toBe(true)
    expect(approvalBlock(change)).toBe('')
    expect(approvalBlock({ ...change, skillChange: { ...change.skillChange, rootKey: null } })).toContain('来源')
    expect(approvalBlock({ ...change, skillChange: { ...change.skillChange, revision: null } })).toContain('版本')
    expect(approvalBlock({ ...change, skillChange: { ...change.skillChange, changes: [{ ...file, binary: true }] } }, caps)).toContain('二进制')
    expect(() => decisionBody(change, task, true, true, true)).toThrow('自动继续')
  })

  it('审批快照绑定完整变更、参数数组与执行包，状态和执行结果不改变预览', () => {
    expect(samePreview(change, { ...change, skillChange: { ...change.skillChange, changes: [] } })).toBe(false)
    for (const patch of [{ args: ['--format a b'] }, { packageSha256: 'b'.repeat(64) }, { outputs: ['new.md'] }, { runtimeSha256: 'd'.repeat(64) }]) {
      expect(samePreview(script, { ...script, skillScript: { ...script.skillScript, ...patch } })).toBe(false)
    }
    const result = { skillId: 's', version: 4, executionId: null, status: 'COMPLETED', errorCode: null } as const
    const saved = { ...change, status: 'APPROVED', skillResult: result } as const
    expect(samePreview(change, saved)).toBe(true)
    expect(savedVersion(saved)).toEqual({ id: 's', version: 4 })
    expect(savedVersion({ ...saved, skillResult: { ...result, status: 'RUNNING' } })).toBeUndefined()
    expect(approvalOutcome({ ...saved, skillResult: null, taskStatus: 'COMPLETED' })).not.toContain('已保存')
    expect(approvalOutcome({ ...saved, skillResult: { ...result, status: 'PENDING_REVIEW' } })).toContain('核对')
  })

  it('无项目文本任务可独立选择继续，监控、文件交付、隔离和解释器异常时禁止运行', () => {
    expect(canDecide(script, task, false, true)).toBe(true)
    expect(canDecide(script, { ...task, sourceType: 'MONITOR' }, true, true)).toBe(false)
    expect(canDecide(script, { ...task, deliveryType: 'TEXT_FILE' }, true, true)).toBe(false)
    expect(canDecide(script, { ...task, agentId: 'another' }, true, true)).toBe(false)
    expect(decisionBody(script, task, false, false, true)).toEqual({ version: 4 })
    expect(decisionBody(script, task, false, true, true)).toEqual({ version: 4, autoContinue: true })
    expect(approvalBlock(script, caps)).toBe('')
    expect(approvalBlock({ ...script, skillScript: { ...script.skillScript, runtimeSha256: '' } }, caps)).toContain('摘要')
    expect(approvalBlock(script, { ...caps, scriptIsolationAvailable: false })).toContain('隔离')
    expect(approvalBlock(script, { ...caps, runtimes: [] })).toContain('解释器')
    expect(approvalBlock({ ...script, skillScript: { ...script.skillScript, network: true } }, caps)).toContain('网络')
    expect(approvalBlock({ ...script, skillScript: { ...script.skillScript, outputs: ['../other.md'] } }, caps)).toContain('路径')
  })

  it('结果不确定时优先核对原件，审批失效保留原因', () => {
    const result = { skillId: 's', version: null, executionId: null, status: 'FAILED', errorCode: 'SKILL_WRITE_UNCERTAIN' } as const
    const uncertain = approvalOutcome({ ...change, status: 'APPROVED', skillResult: result })
    expect(uncertain).toContain('关联原件')
    expect(uncertain).not.toContain('未保存')
    expect(approvalOutcome({ ...change, status: 'SUPERSEDED', skillResult: { ...result, errorCode: 'SKILL_APPROVAL_STALE' } })).toContain('SKILL_APPROVAL_STALE')
  })

  it('审批冲突仅展示识别到的原因，不透出原路径等详情', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const message = '申请范围已失效，需重新申请'
    const failure = (reason: string) => Response.json({ code: 'SKILL_APPROVAL_STALE', message, reason }, { status: 409 })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(failure('SKILL_SOURCE_CHANGED'))
      .mockResolvedValueOnce(failure('D:/private/test')).mockResolvedValueOnce(failure('SKILL_UNKNOWN')))
    const decide = () => api('/api/approvals/1/approve', {
      method: 'POST', agentId: 'writer', body: { version: 1 }, skillReview: true,
    }).catch(approvalFailure)
    expect(await decide()).toContain('关联目录中的原文件已变化')
    expect(await decide()).toBe(message)
    expect(await decide()).toBe(message)
    expect(JSON.stringify(log.mock.calls)).not.toContain('D:/private/test')
  })

  it('脚本正文与依赖清单只读审批冻结包，清单缺失时阻止读取正文', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const files = [{ path: 'scripts/格式.py', sha256: 'a'.repeat(64) }]
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ files }))
      .mockResolvedValueOnce(new Response('print("周报")')).mockResolvedValueOnce(Response.json({ files: [] }))
    vi.stubGlobal('fetch', fetcher)
    expect(await readScriptPackage(script)).toEqual({ files, text: 'print("周报")' })
    expect(fetcher.mock.calls[0][0]).toContain('/api/approvals/ap%2F1/script-files')
    expect(fetcher.mock.calls[1][0]).toContain('script-files?path=' + encodeURIComponent(files[0].path))
    for (const [, options] of fetcher.mock.calls) expect(options.headers).toEqual({ 'X-Agent-Id': 'writer' })
    await expect(readScriptPackage(script)).rejects.toThrow('冻结包清单')
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('脚本执行由审批 ID 和执行 ID 关联，不能依据当前任务或审批版号推断成功', () => {
    const s = { taskId: 't', approvalId: 'ap/1', stepNo: 1, kind: 'SKILL_SCRIPT', executionId: 'e' } as Step
    const approved = { ...script, status: 'APPROVED', taskStatus: 'COMPLETED',
      skillResult: { status: 'RUNNING', skillId: 's', version: 3, executionId: 'e', errorCode: null } } as const
    expect(approvalOutcome(approved)).not.toContain('执行成功')
    expect(approvalStep(approved, [s])).toEqual(s)
    expect(() => approvalStep(approved, [{ ...s, executionId: 'other' }])).toThrow('步骤不一致')
  })
})
