import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  forgetSkillDrafts, mentions, nameKey, removeMention, resolveSelection, selectionProblem,
  skillDraft, taskSkills, type SkillChoice, type SkillResolution,
} from '../src/skillSelection'
import { getTaskSkills, inspectNewTask, skillFailures, takeNewTask, taskStatusText, unverifiedSkill, usageLabels } from '../src/tasks'
import { store } from '../src/store'

const choice: SkillChoice = { skillId: 'writing', scope: 'PRIVATE', name: '周报-A', version: 2 }
const matched: SkillResolution = {
  mode: 'EXPLICIT', errors: [], unresolved: [],
  resolved: [
    { skillId: 'writing', name: '周报-A', version: 2, trigger: 'BOTH' },
    { skillId: 'reader', name: '核对', version: 4, trigger: 'MENTION' },
  ],
}

afterEach(() => {
  forgetSkillDrafts('a')
  forgetSkillDrafts('b')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('当前输入的技能联想', () => {
  it('中文标点与空白后允许点名，UTF-16 位置可直接用于文本框选区', () => {
    const input = '😀，$周报-A 还有：$核对。 $'
    const tokens = mentions(input)
    expect(tokens[0].start).toBe(3)
    expect(tokens.map(t => input.slice(t.start, t.end))).toEqual(['$周报-A', '$核对', '$'])
    expect(nameKey('周报-Ａ')).toBe(nameKey('周报-a'))
  })

  it('跳过金额、普通文字内部、转义、行内和围栏代码，关闭围栏后正常联想', () => {
    const input = [
      'a$忽略 $123.45 $９８ \\$转义 ` $行内 ` `` $代码 ``',
      '  ```js', ' $示例', '  ```', '~~~', ' $脚本', '~~~', '$有效',
    ].join('\n')
    expect(mentions(input).map(t => t.name)).toEqual(['有效'])
  })

  it('一次移除全部同名标记，保留普通文字、金额和代码', () => {
    const input = '$周报-Ａ 做个周报，$周报-a。 ` $周报-A ` $1 \\$周报-A $核对'
    expect(removeMention(input, choice.name)).toBe('做个周报，。 ` $周报-A ` $1 \\$周报-A $核对')
  })

  it('与解析接口使用相同的中文引号和名称边界，不把未知名称拆成已知前缀', () => {
    const text = '「$核对」『$周报-A』〈$摘要〉～$复核 $周报é $１２３ $٣٤'
    expect(mentions(text).map(m => m.name)).toEqual(['核对', '周报-A', '摘要', '复核', '周报é'])
    expect(removeMention(text, '周报')).toBe(text)
    expect(removeMention('「$核对」', '核对')).toBe('「」')
  })
})

describe('会话技能选择和提交', () => {
  it('切回原会话保留选择及未确认的提交，删除仅影响原角色', () => {
    const first = skillDraft('a/one')
    first.picked.push(choice)
    first.uncertain = true
    expect(skillDraft('a/two').picked).toEqual([])
    expect(skillDraft('a/one').uncertain).toBe(true)
    skillDraft('b/one').off = true
    forgetSkillDrafts('a')
    expect(skillDraft('a/one').picked).toEqual([])
    expect(skillDraft('a/one').uncertain).toBe(false)
    expect(skillDraft('b/one').off).toBe(true)
  })

  it('只向解析接口传原文和点选项，任务 expected 使用服务端去重后的完整并集', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(matched))
    vi.stubGlobal('fetch', request)
    const draft = skillDraft('a/one')
    draft.picked = [choice]
    const input = '$周报-A $核对 核对本周记录'
    const result = await resolveSelection('a', input, draft.picked)
    const [url, options] = request.mock.calls[0]
    expect(url).toMatch(/\/api\/skills\/resolve$/)
    expect(options?.headers).toMatchObject({ 'X-Agent-Id': 'a' })
    expect(JSON.parse(String(options?.body))).toEqual({ input, selectedIds: ['writing'], mode: 'EXPLICIT' })
    expect(selectionProblem(result, draft, 2)).toBe('')
    expect(taskSkills(draft, result)).toEqual({
      mode: 'EXPLICIT', selectedIds: ['writing'], expected: [
        { skillId: 'writing', name: '周报-A', version: 2 }, { skillId: 'reader', name: '核对', version: 4 },
      ],
    })
  })

  it('纯点名没有点选 ID，关闭或空选择不携带旧 ID 和版本', () => {
    const draft = skillDraft('a/one')
    expect(taskSkills(draft)).toEqual({ mode: 'AUTO' })
    expect(taskSkills(draft, { ...matched, resolved: [matched.resolved[1]] })).toEqual({
      mode: 'EXPLICIT', selectedIds: [], expected: [{ skillId: 'reader', name: '核对', version: 4 }],
    })
    draft.off = true
    expect(taskSkills(draft, matched)).toEqual({ mode: 'OFF' })
  })

  it('点名和点选都不能静默更换版本、同名 ID、名称或降级为自动', () => {
    const draft = skillDraft('a/one')
    for (const key of ['picked', 'mentioned'] as const) {
      draft[key] = [choice]
      for (const change of [{ version: 3 }, { skillId: 'public' }, { name: '周报-B' }]) {
        const result = { ...matched, resolved: [{ ...matched.resolved[0], ...change }] }
        expect(selectionProblem(result, draft, 5)).toContain('重新选择')
      }
      expect(selectionProblem({ ...matched, mode: 'AUTO', resolved: [] }, draft, 5)).toContain('重新选择')
      draft[key] = []
    }
  })

  it('拦截未识别、超出服务端上限和出错的解析结果', () => {
    const draft = skillDraft('a/one')
    const unresolved = [{ start: 0, end: 3, name: '未知', reason: 'UNAVAILABLE' }]
    expect(selectionProblem({ ...matched, unresolved }, draft, 5)).toContain('普通文字')
    expect(selectionProblem(matched, draft, 1)).toContain('最多使用 1')
    expect(selectionProblem({ ...matched, errors: [{ message: '来源不可用' }] }, draft, 5)).toContain('来源不可用')
  })

  it('解释真实解析接口返回的字符串错误，显示实际数量和本次上限', () => {
    const draft = skillDraft('a/one')
    expect(selectionProblem({ ...matched, errors: ['SKILL_UNAVAILABLE'] }, draft, 5)).toContain('已不可用')
    const problem = selectionProblem({ ...matched, errors: ['SKILL_LIMIT_EXCEEDED'] }, draft, 1)
    expect(problem).toContain('已选 2')
    expect(problem).toContain('最多使用 1')
  })
})

describe('技能使用详情', () => {
  it('新任务并行查询任务、加载结果与操作步骤，同一角色详情仅复用一次', async () => {
    const usage = { agentId: 'a', taskId: 't', state: 'FAILED', mode: 'AUTO', errorCode: 'SKILL_MATCH_FAILED', items: [] }
    const request = vi.fn<typeof fetch>().mockImplementation(async url =>
      Response.json(String(url).endsWith('/skills') ? usage : String(url).endsWith('/operations') ? [] : { id: 't', agentId: 'a' }))
    vi.stubGlobal('fetch', request)
    inspectNewTask({ id: 't', agentId: 'a' })
    expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/api/tasks/t', '/api/tasks/t/skills', '/api/tasks/t/operations',
    ])
    for (const [, options] of request.mock.calls) expect(options?.headers).toMatchObject({ 'X-Agent-Id': 'a' })
    expect(takeNewTask('b', 't')).toBeUndefined()
    expect(takeNewTask('a', 'other')).toBeUndefined()
    const reads = takeNewTask('a', 't')!
    expect(takeNewTask('a', 't')).toBeUndefined()
    const data = await reads.skills!
    expect(data.errorCode).toBe('SKILL_MATCH_FAILED')
    expect(skillFailures[data.errorCode!]).toContain('自动匹配')
    expect(await reads.steps).toEqual([])
  })

  it('任务详情等待期间收到 SSE 时只丢弃已过期的技能或步骤预读', async () => {
    const usage = { agentId: 'a', taskId: 't', state: 'PENDING', mode: 'AUTO', errorCode: null, items: [] }
    vi.stubGlobal('fetch', vi.fn(async url => Response.json(String(url).endsWith('/skills') ? usage : [])))
    inspectNewTask({ id: 't', agentId: 'a' })
    const reads = takeNewTask('a', 't')!
    const steps = reads.steps
    await expect(reads.skills).resolves.toEqual(usage)
    store.taskSkillRevision++
    expect(reads.skills).toBeUndefined()
    expect(reads.steps).toBe(steps)
    store.operationRevision++
    expect(reads.steps).toBeUndefined()
  })

  it('人工核对不能将未核验的技能写回与脚本执行标为成功', () => {
    expect(unverifiedSkill('SKILL_WRITE_UNCERTAIN', [])).toBe(true)
    expect(unverifiedSkill('SKILL_EXECUTION_UNCERTAIN', [])).toBe(true)
    for (const kind of ['SKILL_CHANGE', 'SKILL_SCRIPT']) {
      expect(unverifiedSkill('SERVICE_RESTART', [{ kind, status: 'PENDING_REVIEW' }])).toBe(true)
      expect(unverifiedSkill(null, [{ kind, status: 'RUNNING' }])).toBe(true)
      expect(unverifiedSkill(null, [{ kind, status: 'COMPLETED' }])).toBe(false)
    }
    expect(unverifiedSkill('SERVICE_RESTART', [])).toBe(false)
  })

  it('只读取任务实际记录，排队更新后保留历史名称、提交版本和实际版本', async () => {
    const saved = {
      taskId: 't/2', agentId: 'a', state: 'FAILED', mode: 'EXPLICIT', frozenAt: 123,
      items: [
        { name: '旧名', submittedVersion: 2, version: 3, sourceAvailable: false, status: 'LOADED', round: 1 },
        { name: '不可用', status: 'FAILED', round: 2, errorCode: 'SKILL_UNAVAILABLE' },
      ],
    }
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(saved))
    vi.stubGlobal('fetch', request)
    await expect(getTaskSkills('a', saved.taskId)).resolves.toEqual(saved)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0]).toContain('/api/tasks/t%2F2/skills')
    expect(request.mock.calls[0][1]?.headers).toMatchObject({ 'X-Agent-Id': 'a' })
  })

  it('拒绝其他角色和其他任务的记录，不把错误展示为无匹配', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Response.json({ agentId: 'b', taskId: 't', state: 'NO_MATCH', items: [] })))
    await expect(getTaskSkills('a', 't')).rejects.toThrow('不一致')
    await expect(getTaskSkills('b', 'other')).rejects.toThrow('不一致')
  })

  it('区分七种记录状态；纯文本已批准时不能仅按项目绑定推测是否在运行脚本', () => {
    expect(new Set(Object.values(usageLabels)).size).toBe(7)
    for (const projectId of ['p', null]) {
      expect(taskStatusText({ status: 'SAVING', projectId, deliveryType: 'TEXT' }, true)).toBe('保存或执行中')
      expect(taskStatusText({ status: 'SAVING', projectId, deliveryType: 'TEXT_FILE' }, true)).toBe('保存中')
    }
  })
})
