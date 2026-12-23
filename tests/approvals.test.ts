import { describe, expect, it } from 'vitest'
import {
  approvalOutcome, approvalQuery, canDecide, revisionBody, revisionError, sameArtifact, samePreview,
  type Approval, type ArtifactInfo, type Revision,
} from '../src/approvals'
import type { Task } from '../src/types'

const original: Approval = {
  id: 'request-a', taskId: 'task', agentId: 'writer', conversationId: 'chat', version: 1,
  status: 'PENDING', taskStatus: 'WAITING_APPROVAL', deliveryType: 'TEXT_FILE', fileName: '初稿.txt',
  sizeBytes: 4, sha256: 'digest', createdAt: 1, decidedAt: null, content: 'a\r\nb', relativePath: 'task/初稿.txt',
  action: 'SAVE_TEXT_FILE', impact: '新增文件', verification: '核对内容', errorCode: null, artifactId: null, operations: [],
}
const task: Task = {
  id: original.taskId, approvalId: original.id, agentId: original.agentId, conversationId: original.conversationId,
  status: 'WAITING_APPROVAL', turnId: 'turn-1', goal: '生成文件', progress: '', errorCode: null, createdAt: 1,
  startedAt: 2, finishedAt: null, restartPaused: false, reviewedAt: null, reviewResult: null,
}

it('分页和单一审批状态仅用于列表，统计按角色、任务覆盖所有版本', () => {
  const { list, counts } = approvalQuery('writer', '001', 'PENDING', 2)
  expect(list).toBe('/api/approvals?agentId=writer&taskId=001&status=PENDING&page=2&pageSize=20')
  expect(counts).toBe('/api/approvals/statistics?agentId=writer&taskId=001')
  expect(approvalQuery('', '', '', 1)).toEqual({
    list: '/api/approvals?page=1&pageSize=20', counts: '/api/approvals/statistics',
  })
})

describe('审批绑定用户已预览的版本和目标', () => {
  it('任务即使仍在等待，旧版本、其他角色与保存中的申请也不能批准', () => {
    expect(canDecide(original, task)).toBe(true)
    expect(canDecide({ ...original, status: 'SUPERSEDED' }, task)).toBe(false)
    expect(canDecide({ ...original, taskStatus: 'SAVING' }, task)).toBe(false)
    expect(canDecide({ ...original, version: 1.5 }, task)).toBe(false)
    expect(canDecide(original, { ...task, agentId: 'designer' })).toBe(false)
    expect(canDecide(original, { ...task, status: 'SAVING' })).toBe(false)
    expect(canDecide(original, { ...task, approvalId: 'request-b' })).toBe(false)
  })

  it('审批状态更新不会替换预览，但改版、正文或目标变化时必须重新核对', () => {
    expect(samePreview(original, { ...original, status: 'APPROVED', decidedAt: 3 })).toBe(true)
    for (const change of [{ id: 'request-b' }, { version: 2 }, { content: 'other' }, { sha256: 'changed' },
      { fileName: '新版.txt' }, { agentId: 'other' }, { relativePath: 'other/初稿.txt' }]) {
      expect(samePreview(original, { ...original, ...change })).toBe(false)
    }
  })
})

describe('改版范围', () => {
  const next: Revision = { fileName: '定稿.md', deliveryType: 'MARKDOWN_FILE', content: original.content }
  it('单改文件名或类型时不重传正文，用户改正文时保留输入原文', () => {
    expect(revisionError(original, next)).toBe('')
    expect(revisionBody(original, next)).toEqual({ version: 1, deliveryType: 'MARKDOWN_FILE', fileName: '定稿.md' })
    const content = '# 定稿\n\n第一段。\n'
    expect(revisionBody(original, { ...next, content })).toEqual({ ...next, version: 1, content })
  })

  it('阻止未改动、非法文件名、空白或超过 UTF-16 上限的正文', () => {
    expect(revisionError(original, original)).not.toBe('')
    expect(revisionError(original, { ...next, fileName: 'CON.md' })).not.toBe('')
    expect(revisionError(original, { ...next, content: ' \t\n' })).not.toBe('')
    const limit = '🌳'.repeat(16000)
    expect(revisionError(original, { ...next, content: limit })).toBe('')
    expect(revisionError(original, { ...next, content: limit + 'x' })).not.toBe('')
  })
})

it('批准不代表保存成功，结合任务状态和产物记录展示实际结果', () => {
  const approved = { ...original, status: 'APPROVED' } as const
  expect(approvalOutcome({ ...approved, taskStatus: 'SAVING' })).toContain('正在保存')
  expect(approvalOutcome({ ...approved, taskStatus: 'FAILED', errorCode: 'FILE_EXISTS' })).toContain('未覆盖')
  expect(approvalOutcome({ ...approved, taskStatus: 'PENDING_REVIEW' })).toContain('核对本机文件')
  expect(approvalOutcome({ ...approved, taskStatus: 'COMPLETED' })).not.toContain('已保存')
  expect(approvalOutcome({ ...approved, taskStatus: 'COMPLETED', artifactId: 'file' })).toContain('已保存')
})

it('产物列表与详情比对归属和保存时的元数据，当前完整性以详情为准', () => {
  const file: ArtifactInfo = { ...original, id: 'artifact', approvalId: original.id, integrity: 'VERIFIED' }
  expect(sameArtifact(file, { ...file, integrity: 'MODIFIED' })).toBe(true)
  expect(sameArtifact(file, { ...file, agentId: 'other' })).toBe(false)
  expect(sameArtifact(file, { ...file, taskId: 'other' })).toBe(false)
  expect(sameArtifact(file, { ...file, approvalId: 'other' })).toBe(false)
  expect(sameArtifact(file, { ...file, sha256: 'other' })).toBe(false)
})
