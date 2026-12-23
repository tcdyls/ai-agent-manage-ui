import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { origin } from '../src/api'
import {
  checkRule, currentRisk, isCurrentReading, localStop, ruleStatus, sampleBody, validAdvice,
  type Advice, type MonitorEvent, type MonitorRule, type RuleDefinition,
} from '../src/monitor'
import {
  analyze, changeRule, deleteRule, monitorDetail, monitorPage, saveRule, submitSample,
} from '../src/monitorApi'

const now = 1798000203000
const definition: RuleDefinition = {
  name: '营地补给', source: 'HTTP', target: '北侧营地', metric: '粮食', unit: '份', direction: 'BELOW',
  criticalThreshold: 10, warningThreshold: 30, recoveryThreshold: 40, ttlSeconds: 60, autoAnalyze: false,
  desktopEnabled: false, goal: '核对补给', stopAt: now + 100000,
}
const rule: MonitorRule = {
  ...definition, id: 'rule-1', agentId: 'writer', version: 2, status: 'ENABLED', state: 'WARNING',
  cycleId: 'cycle-2', currentEventId: 'e2', sampleId: 's2', observedAt: now, receivedAt: now + 20,
  value: 22, validUntil: now + 60000, createdAt: now - 1000, updatedAt: now - 500,
}
const event: MonitorEvent = {
  id: 'e2', ruleId: rule.id, agentId: 'writer', ruleVersion: 2, type: 'WARNING', cycleId: 'cycle-2',
  sampleId: 's2', observedAt: now, receivedAt: now + 20, value: 22, createdAt: now + 23, detectionMs: 3,
}
const advice: Advice = {
  id: 'a1', agentId: 'writer', ruleId: rule.id, eventId: event.id, riskLevel: 'WARNING', attempt: 2,
  status: 'VALID', taskId: 't2', summary: '库存低', recommendation: '补给', reason: '余量不足',
  alternative: '返程', errorCode: null, createdAt: now, startedAt: now + 30, finishedAt: now + 60,
  durationMs: 30, expiredAt: null,
}
const sample = { eventId: '9007199254740993', value: '0', observedAt: '', context: '' }

describe('监控规则和本地读数校验', () => {
  it('两个预警方向使用严格的阈值顺序，停止时间按本地时区往返', () => {
    expect(() => checkRule(definition, now)).not.toThrow()
    expect(() => checkRule({ ...definition, direction: 'ABOVE', criticalThreshold: 50, recoveryThreshold: 25 }, now))
      .not.toThrow()
    expect(() => checkRule({ ...definition, direction: 'ABOVE' }, now)).toThrow('高值预警')
    expect(() => checkRule({ ...definition, recoveryThreshold: 30 }, now)).toThrow('低值预警')
    expect(() => checkRule({ ...definition, criticalThreshold: -Infinity }, now)).toThrow('有限数字')
    expect(() => checkRule({ ...definition, ttlSeconds: 0.1 }, now)).toThrow('有效期')
    expect(() => checkRule({ ...definition, stopAt: now }, now)).toThrow('停止时间')
    expect(Date.parse(localStop(now + 123))).toBe(now + 123)
    expect(localStop(null)).toBe('')
  })
  it('采集 ID 保留字符串，读数零和显式时间不被默认值覆盖', () => {
    expect(sampleBody(sample, now)).toEqual({ eventId: sample.eventId, value: 0, observedAt: now })
    const body = sampleBody({ ...sample, observedAt: now - 50, context: '{"人数":3,"返程":false,"区域":"北"}' }, now)
    expect(body).toMatchObject({ observedAt: now - 50, context: { 人数: 3, 返程: false, 区域: '北' } })
    expect(() => sampleBody({ ...sample, value: '' }, now)).toThrow('有限数字')
    expect(() => sampleBody({ ...sample, observedAt: 1.2 }, now)).toThrow('整数')
    expect(() => sampleBody({ ...sample, eventId: ' ' }, now)).toThrow('采集 ID')
  })
  it('拒绝嵌套结构、空键、过长值和超限上下文', () => {
    const invalid = [
      '[]', 'not-json', '{" ":false}', '{"x":null}', '{"x":[]}', '{"x":{}}', '{"x":1e500}',
      JSON.stringify({ a: 'a'.repeat(257) }), JSON.stringify({ ['b'.repeat(65)]: 1 }),
      JSON.stringify(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i, false]))),
      JSON.stringify(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i, 'a'.repeat(240)]))),
    ]
    for (const context of invalid) expect(() => sampleBody({ ...sample, context }, now)).toThrow('上下文')
  })
})

describe('建议与采样时效', () => {
  it('时效边界、规则变更和旧事件都撤下当前建议', () => {
    const data = { rule, event, advice }
    expect(validAdvice(data, now + 1000)).toBe(true)
    expect(validAdvice(data, now + 60000)).toBe(false)
    expect(ruleStatus(rule, now + 100000)).toBe('EXPIRED')
    expect(validAdvice({ ...data, rule: { ...rule, stopAt: now } }, now)).toBe(false)
    for (const state of ['STALE', 'NORMAL', 'CRITICAL', 'WAITING_DATA'] as const) {
      expect(validAdvice({ ...data, rule: { ...rule, state } }, now)).toBe(false)
    }
    for (const status of ['DISABLED', 'PAUSED', 'EXPIRED'] as const) {
      expect(isCurrentReading({ ...rule, status }, now)).toBe(false)
    }
    expect(isCurrentReading({ ...rule, state: 'WAITING_DATA' }, now)).toBe(false)
    expect(currentRisk({ ...data, event: { ...event, ruleVersion: 1 } }, now)).toBe(false)
    expect(currentRisk({ ...data, event: { ...event, cycleId: 'previous' } }, now)).toBe(false)
    expect(validAdvice({ ...data, advice: { ...advice, eventId: 'e1' } }, now)).toBe(false)
    expect(validAdvice({ ...data, advice: { ...advice, agentId: 'designer' } }, now)).toBe(false)
    expect(validAdvice({ ...data, advice: { ...advice, status: 'EXPIRED' } }, now)).toBe(false)
  })
})

describe('监控接口归属与全量定义', () => {
  const request = vi.fn<typeof fetch>()
  const response = (body: unknown) => new Response(JSON.stringify(body))
  const filters = { agentId: 'writer', ruleId: rule.id, eventId: 'e2', type: 'WARNING', status: 'VALID', state: '' }
  const page = { items: [], page: 1, pageSize: 20, total: 0 }
  beforeEach(() => {
    vi.stubGlobal('fetch', request)
    vi.spyOn(console, 'info').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    request.mockReset()
  })
  it('新建携带启用选项，编辑不传 enabled，停启和 204 删除均无请求体', async () => {
    request.mockImplementation(async () => response(rule))
    await saveRule('writer', definition, undefined, false)
    await saveRule('writer', definition, rule.id, true)
    for (const action of ['pause', 'disable', 'enable'] as const) await changeRule(rule, action)
    request.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteRule(rule)
    expect(request.mock.calls.map(([url]) => url)).toEqual(['', '/rule-1', '/rule-1/pause', '/rule-1/disable',
      '/rule-1/enable', '/rule-1'].map(suffix => origin + '/api/monitor-rules' + suffix))
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'PUT', 'POST', 'POST', 'POST', 'DELETE'])
    expect(request.mock.calls[0][1]?.body).toBe(JSON.stringify({ ...definition, enabled: false }))
    expect(request.mock.calls[1][1]?.body).toBe(JSON.stringify(definition))
    for (const [, init] of request.mock.calls) expect(init?.headers).toMatchObject({ 'X-Agent-Id': 'writer' })
    for (const [, init] of request.mock.calls.slice(2)) expect(init?.body).toBeUndefined()
  })
  it('单规则事件历史使用角色头，统计不带分页，全局查询不带角色头', async () => {
    request.mockImplementation(async () => response(page))
    await monitorPage('event', filters, 3, true)
    await monitorPage('event', filters, 1, false)
    await monitorPage('advice', filters, 2, false)
    await monitorPage('rule', { ...filters, status: 'ENABLED', state: 'STALE' }, 1, false)
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      '/monitor-rules/rule-1/events?type=WARNING&page=3&pageSize=20',
      '/monitor-events/statistics?agentId=writer&ruleId=rule-1&type=WARNING',
      '/monitor-events?agentId=writer&ruleId=rule-1&type=WARNING&page=1&pageSize=20',
      '/monitor-events/statistics?agentId=writer&ruleId=rule-1&type=WARNING',
      '/monitor-advices?agentId=writer&ruleId=rule-1&eventId=e2&status=VALID&page=2&pageSize=20',
      '/monitor-rules?agentId=writer&status=ENABLED&state=STALE&page=1&pageSize=20',
    ].map(suffix => origin + '/api' + suffix))
    expect(request.mock.calls[0][1]?.headers).toEqual({ 'X-Agent-Id': 'writer' })
    for (const [, init] of request.mock.calls.slice(1)) expect(init?.headers).toEqual({})
  })
  it('重复回执不伪造新事件，分析使用平台事件 ID，不使用采集 ID', async () => {
    const receipt = { accepted: false, duplicate: true, eventId: null, currentEventId: event.id }
    request.mockResolvedValueOnce(response(receipt)).mockResolvedValueOnce(response(advice))
    expect(await submitSample(rule, sampleBody(sample, now))).toEqual(receipt)
    expect(await analyze(event)).toEqual(advice)
    expect(request).toHaveBeenLastCalledWith(origin + '/api/monitor-events/e2/analyze', expect.objectContaining({
      method: 'POST', headers: { 'X-Agent-Id': 'writer' }, body: undefined,
    }))
  })
  it('从建议进入时按原始角色读取建议、规则和事件详情', async () => {
    request.mockResolvedValueOnce(response(advice)).mockResolvedValueOnce(response(rule)).mockResolvedValueOnce(response(event))
    expect(await monitorDetail({ kind: 'advice', id: 'a1', agentId: 'writer' })).toEqual({ advice, rule, event })
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      origin + '/api/monitor-advices/a1', origin + '/api/monitor-rules/rule-1', origin + '/api/monitor-events/e2',
    ])
    for (const [, init] of request.mock.calls) expect(init?.headers).toEqual({ 'X-Agent-Id': 'writer' })
  })
})
