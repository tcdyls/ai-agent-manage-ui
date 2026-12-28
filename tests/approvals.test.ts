import { describe, expect, it } from 'vitest'
import {
  approvalOutcome, approvalQuery, approvalStep, canAutoContinue, canDecide, decisionBody,
  revisionBody, revisionError, sameArtifact, samePreview,
  type Approval, type ArtifactInfo, type ProjectApproval, type Revision,
} from '../src/approvals'
import type { Task } from '../src/types'
import type { Step } from '../src/operations'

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

describe('项目文件与命令审批', () => {
  const projectTask: Task = { ...task, deliveryType: 'TEXT', projectId: 'demo' }
  const scope = { projectId: 'demo', reason: '测试', impact: '仅本项目', verification: '核对执行记录' }
  const change = { path: 'demo.txt', before: null, after: '说明', sha256: null, diff: '+说明' }
  const command = {
    projectId: 'demo', projectRoot: 'D:\\demo', cwd: 'C:\\java', executable: 'C:\\java\\java.exe',
    command: ['java', '--version'], sha256: 'exe', indexSha256: null,
  }
  const file: ProjectApproval = {
    ...original, content: null, relativePath: change.path, fileName: change.path, action: 'PROJECT_FILE',
    deliveryType: 'PROJECT_FILE', executionResult: null,
    projectOperation: { ...scope, action: 'PROJECT_FILE', change, command: null },
  }
  const run: ProjectApproval = {
    ...file, relativePath: null, fileName: 'java --version', action: 'PROJECT_COMMAND', deliveryType: 'PROJECT_COMMAND',
    projectOperation: { ...scope, action: 'PROJECT_COMMAND', change: null, command },
  }
  const executionResult = { exitCode: 0, timedOut: false, output: 'java 21', durationMs: 80, truncated: false }
  it('区分新增和修改空文件，不能跨任务、项目、交付类型或审批状态决策', () => {
    const edit = { ...change, before: '', sha256: 'empty' }
    expect(canDecide(file, projectTask)).toBe(true)
    expect(canDecide({ ...file, projectOperation: { ...file.projectOperation, change: edit } }, projectTask)).toBe(true)
    expect(canDecide({ ...file, projectOperation: { ...file.projectOperation, command } }, projectTask)).toBe(false)
    expect(canDecide({ ...file, projectOperation: { ...file.projectOperation, change: { ...edit, sha256: null } } }, projectTask)).toBe(false)
    expect(canDecide(file, { ...projectTask, projectId: 'other' })).toBe(false)
    expect(canDecide(file, { ...projectTask, deliveryType: 'TEXT_FILE' })).toBe(false)
    expect(canDecide(file, { ...projectTask, id: 'task-other' })).toBe(false)
    expect(canDecide({ ...file, status: 'APPROVED' }, projectTask)).toBe(false)
  })

  it('P5 命令仅允许三个参数组合，不从摘要推导执行范围', () => {
    function allowed(args: string[]) {
      const operation = { ...run.projectOperation, command: { ...command, command: args } }
      return canDecide({ ...run, projectOperation: operation }, projectTask)
    }
    expect(allowed(['java', '--version'])).toBe(true)
    expect(allowed(['git', '--version'])).toBe(true)
    expect(allowed(['git', 'ls-files', '--cached'])).toBe(true)
    expect(allowed(['git', 'status'])).toBe(false)
    expect(allowed(['java --version'])).toBe(false)
    expect(canDecide({ ...run, projectOperation: { ...run.projectOperation, command: null } }, projectTask)).toBe(false)
    expect(canDecide({ ...run, projectOperation: { ...run.projectOperation, command: { ...command, projectId: 'other' } } }, projectTask)).toBe(false)
  })

  it('确认前必须复核操作快照，执行结果变化不改变申请范围', () => {
    expect(samePreview(run, { ...run, executionResult, status: 'APPROVED', taskStatus: 'COMPLETED' })).toBe(true)
    expect(samePreview(file, { ...file, projectOperation: { ...file.projectOperation, change: { ...change, after: '另一份内容' } } })).toBe(false)
    expect(samePreview(run, { ...run, projectOperation: { ...run.projectOperation, command: { ...command, sha256: 'changed' } } })).toBe(false)
  })

  it('已批准后按项目变更与任务状态提示，待核对时不承诺执行成功', () => {
    const approved = { ...file, status: 'APPROVED' } as const
    expect(approvalOutcome({ ...approved, taskStatus: 'COMPLETED' })).toContain('项目文件变更已完成')
    expect(approvalOutcome({ ...approved, taskStatus: 'FAILED', errorCode: 'PROJECT_FILE_CHANGED' })).toContain('未覆盖')
    expect(approvalOutcome({ ...approved, taskStatus: 'PENDING_REVIEW', errorCode: 'SERVICE_RESTART' })).toContain('勿重复')
    expect(approvalOutcome({ ...approved, taskStatus: 'COMPLETED', errorCode: 'WRITE_UNCERTAIN' })).toContain('核对')
    expect(approvalOutcome({ ...run, status: 'REJECTED' })).toContain('未执行')
    expect(approvalOutcome({ ...run, status: 'CANCELLED' })).toContain('未执行')
  })

  it('命令只有返回正常退出结果才报告成功，超时、缺少结果和非零退出码单独展示', () => {
    const approved = { ...run, status: 'APPROVED', taskStatus: 'COMPLETED' } as const
    expect(approvalOutcome(approved)).toContain('尚无命令执行结果')
    expect(approvalOutcome({ ...approved, executionResult })).toContain('命令执行成功')
    expect(approvalOutcome({ ...approved, executionResult: { ...executionResult, exitCode: 1 } })).toContain('失败')
    expect(approvalOutcome({ ...approved, taskStatus: 'FAILED', errorCode: 'COMMAND_CHANGED' })).toContain('程序或项目索引')
    expect(approvalOutcome({ ...approved, taskStatus: 'SAVING' })).toContain('正在执行')
    expect(approvalOutcome({ ...approved, taskStatus: 'PENDING_REVIEW', errorCode: 'COMMAND_TIMEOUT',
      executionResult: { ...executionResult, timedOut: true } })).toContain('超时')
  })

  const changes = [
    { ...change, before: '', sha256: 'empty', addedLines: 1, removedLines: 0, newDirectories: [] },
    { ...change, path: 'docs/notes.txt', addedLines: 1, removedLines: 0, newDirectories: ['docs'] },
  ]
  const batch: ProjectApproval = {
    ...file, deliveryType: 'PROJECT_FILE_BATCH', action: 'PROJECT_FILE_BATCH', relativePath: null, fileName: '修改 2 个文件',
    projectOperation: { ...scope, action: 'PROJECT_FILE_BATCH', fileCount: 2, change: null, command: null, changes },
  }
  const modelTask = { ...projectTask, model: 'model-a' }

  it('批量变更整份核对，子目录、末项内容、数量或操作类型不符时不得批准', () => {
    const operation = batch.projectOperation
    expect(canDecide(batch, modelTask, true)).toBe(true)
    expect(canDecide(batch, modelTask, false)).toBe(false)
    for (const field of [{ fileCount: 1 }, { command }, { change }, { changes: null },
      { fileCount: 0, changes: [] }, { fileCount: 21, changes: Array(21).fill(change) }]) {
      expect(canDecide({ ...batch, projectOperation: { ...operation, ...field } }, modelTask, true)).toBe(false)
    }
    for (const last of [{ after: '新目标' }, { newDirectories: ['more'] }]) {
      const changed = { ...operation, changes: [changes[0], { ...changes[1], ...last }] }
      expect(samePreview(batch, { ...batch, projectOperation: changed })).toBe(false)
    }
    const oversized = { ...operation, changes: [changes[0], { ...changes[1], after: '字'.repeat(350000) }] }
    expect(canDecide({ ...batch, projectOperation: oversized }, modelTask, true)).toBe(false)
  })

  it('自动继续必须由用户单独选择，仅适用于原模型发起的项目操作', () => {
    expect(decisionBody(batch, modelTask, true, false)).toEqual({ version: 1 })
    expect(decisionBody(batch, modelTask, true, true)).toEqual({ version: 1, autoContinue: true })
    expect(canAutoContinue(run, modelTask, true)).toBe(true)
    expect(canAutoContinue(run, modelTask, false)).toBe(false)
    expect(canAutoContinue(run, { ...projectTask, model: null }, true)).toBe(false)
    expect(canAutoContinue(original, modelTask, true)).toBe(false)
    expect(canAutoContinue(batch, { ...modelTask, approvalId: 'next' }, true)).toBe(false)
    expect(() => decisionBody(run, projectTask, true, true)).toThrow('不支持自动继续')
  })

  it('Git 确认前校验本角色的文件、暂存差异和提交说明，Maven 需要明确许可的参数', () => {
    const git = { agentId: task.agentId, branch: 'main', head: null, files: ['demo.txt'], fileHashes: { 'demo.txt': 'sha' },
      stagedDiff: '+内容', author: '测试作者' }
    function request(args: string[], scope?: typeof git): ProjectApproval {
      return { ...run, projectOperation: { ...run.projectOperation, command: { ...command, command: args, git: scope } } }
    }
    const commit = ['git', 'commit', '-m', '更新说明']
    expect(canDecide(request(commit, git), projectTask, true)).toBe(true)
    expect(canDecide(request(commit, { ...git, stagedDiff: '' }), projectTask, true)).toBe(false)
    expect(canDecide(request(commit, { ...git, agentId: 'other' }), projectTask, true)).toBe(false)
    expect(canDecide(request(['git', 'add', 'demo.txt'], git), projectTask, true)).toBe(true)
    expect(canDecide(request(['git', 'add', 'different.txt'], git), projectTask, true)).toBe(false)
    expect(samePreview(request(commit, git), request([...commit.slice(0, 3), '另一说明'], git))).toBe(false)
    expect(canDecide(request(['mvn', 'test']), projectTask, true)).toBe(true)
    expect(canDecide(request(['mvn', 'deploy']), projectTask, true)).toBe(false)
  })

  it('同一任务历史命令按审批 ID 找执行，后续步骤的任务状态不影响本轮结论', () => {
    const first: Step = { taskId: task.id, stepNo: 1, kind: run.deliveryType, approvalId: run.id,
      status: 'COMPLETED', errorCode: null, autoContinue: true, continued: true, executionId: 'exec-a',
      summary: '', createdAt: 1, finishedAt: 2 }
    const second: Step = { ...first, stepNo: 2, approvalId: 'request-b', executionId: 'exec-b', status: 'FAILED' }
    const prior = { ...run, executionResult, status: 'APPROVED', taskStatus: 'FAILED' } as const
    expect(approvalStep(prior, [second, first])?.executionId).toBe('exec-a')
    expect(approvalStep(prior, [second])).toBeUndefined()
    expect(() => approvalStep(prior, [{ ...first, taskId: 'other' }])).toThrow('步骤不一致')
    expect(approvalOutcome(prior, first, true)).toContain('命令执行成功')
    expect(approvalOutcome(prior, undefined, true)).toContain('未找到')
    const interrupted = { ...first, status: 'PENDING_REVIEW', kind: batch.deliveryType, executionId: null } as const
    expect(approvalOutcome({ ...batch, status: 'APPROVED', taskStatus: 'COMPLETED' }, interrupted)).toContain('勿重复写入')
  })
})
