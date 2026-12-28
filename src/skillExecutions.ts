import { api, fileBlob, saveBlob } from './api'
import type { Execution } from './commands'
import type { Page } from './skills'

interface ScriptOutput {
  id: string
  name: string
  sizeBytes: number
  sha256: string
  verified: boolean
}

export interface SkillExecution {
  id: string
  agentId: string
  taskId: string
  projectId: string | null
  approvalId: string
  skillId: string
  skillVersion: number
  status: Execution['status']
  startedAt: number | null
  finishedAt: number | null
  exitCode: number | null
  errorCode: string | null
  summary: string | null
  outputs: ScriptOutput[]
}

const errors: Record<string, string> = {
  SKILL_SCRIPT_FAILED: '脚本执行失败，请检查退出码和日志。',
  SKILL_SCRIPT_CANCELLED: '脚本已取消，不会自动继续。',
  SKILL_SCRIPT_TIMEOUT: '超过批准的执行时限，脚本已超时。',
  SKILL_OUTPUT_INVALID: '输出未通过核验，请检查声明的文件及范围。',
  SKILL_EXECUTION_UNCERTAIN: '无法确认执行结果，请先人工核对。',
  SKILL_WRITE_UNCERTAIN: '写回结果不确定，请核对关联原件，勿重复提交。',
  SKILL_FILE_NOT_FOUND: '技能文件不存在，请核对原始版本。',
  SKILL_MATCH_FAILED: '无法确定匹配的技能，请重新选择。',
  SKILL_RUNTIME_UNAVAILABLE: '解释器或依赖不可用，请检查本机环境。',
  SKILL_ISOLATION_UNAVAILABLE: '隔离环境不可用，无法运行脚本。',
  SKILL_APPROVAL_STALE: '审批绑定的内容或环境已变化，请重新申请。',
  SKILL_SNAPSHOT_MISSING: '原任务技能快照已不可用，请另发新任务。',
}

export function scriptError(code: string) {
  return errors[code] ? errors[code] + '（' + code + '）' : code
}

export function skillExecutionPath(id: string) {
  return '/api/skill-executions/' + encodeURIComponent(id)
}

export async function getSkillExecution(agentId: string, id: string, cancel = false) {
  const path = skillExecutionPath(id)
  const item = cancel
    ? await api<SkillExecution>(path + '/cancel', { agentId, method: 'POST' })
    : await api<SkillExecution>(path, { agentId })
  if (item.agentId !== agentId || item.id !== id) throw new Error('脚本执行记录与所属智能体不一致，请重新打开。')
  return item
}

export async function skillExecutions(agentId: string, taskId = '', page = 1, status = '', skillId = '') {
  const query = new URLSearchParams()
  if (taskId) query.set('taskId', taskId)
  if (status) query.set('status', status)
  if (skillId) query.set('skillId', skillId)
  query.set('page', String(page))
  query.set('pageSize', '20')
  const result = await api<Page<SkillExecution>>('/api/skill-executions?' + query, { agentId })
  if (result.items.some(item => item.agentId !== agentId || (taskId && item.taskId !== taskId) ||
      (skillId && item.skillId !== skillId))) throw new Error('脚本执行记录与当前选择不一致。')
  return result
}

// 已批准、任务人工标记完成、脚本已核验成功是三个独立状态。
export function scriptSucceeded(item: SkillExecution) {
  return item.status === 'SUCCEEDED' && item.exitCode === 0 && !item.errorCode &&
    Array.isArray(item.outputs) && item.outputs.every(output => output.verified === true)
}

export async function downloadOutput(item: SkillExecution, outputId: string) {
  const output = item.outputs.find(entry => entry.id === outputId)
  if (!output || !scriptSucceeded(item)) throw new Error('只有执行成功且核验通过的输出可以下载。')
  const blob = await fileBlob(skillExecutionPath(item.id) + '/outputs/' + encodeURIComponent(outputId), item.agentId)
  if (blob.size !== output.sizeBytes) throw new Error('输出大小已变化，请刷新执行记录。')
  saveBlob(blob, output.name)
}
