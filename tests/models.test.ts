import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { origin } from '../src/api'
import { useModelBatch, validCandidates } from '../src/modelBatch'
import {
  choiceBody, efforts, emptyChoice, loadCatalog, modelSettings, modelState, modelStatus, selection, verifyModel, type ModelEntry,
} from '../src/models'
import { store } from '../src/store'

const modelA: ModelEntry = {
  id: 'row-a', displayName: '示例 A', model: 'model-a', description: '', isDefault: true,
  supportedReasoningEfforts: [{ reasoningEffort: 'high', description: '深入分析' }],
  defaultReasoningEffort: 'medium', verified: true, inputModalities: ['text'],
}
const modelB = { ...modelA, id: 'row-b', displayName: '示例 B', model: 'model-b', isDefault: false,
  defaultReasoningEffort: 'low', verified: false }
const inherited = { model: 'model-a', modelSource: 'AGENT', reasoningEffort: 'high', reasoningEffortSource: 'CONVERSATION' }
const auth = { status: 'READY', loggedIn: true, planAuthorized: true, modelVerified: true } as const
const request = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('fetch', request)
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  store.p5 = true
  store.p6 = false
  store.auth = auth
  modelState.catalog = [modelA, modelB]
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  request.mockReset()
})

describe('P6 模型能力与批量验证', () => {
  it('没有助手或项目时通过模型能力识别 P6，旧版目录不误判', async () => {
    store.p6 = null
    request.mockResolvedValueOnce(Response.json([modelA]))
      .mockResolvedValueOnce(Response.json([{ ...modelA, availability: 'AVAILABLE', supportsReasoningEffort: true }]))
    await loadCatalog()
    expect(store.p6).toBeNull()
    await loadCatalog()
    expect(store.p6).toBe(true)
    expect(request.mock.calls.every(([, opts]) => opts?.method === 'GET')).toBe(true)
  })
  const plain = { ...modelB, hidden: true, supportsReasoningEffort: false, defaultReasoningEffort: null, supportedReasoningEfforts: [] }
  const image = { ...modelA, model: 'image-only', inputModalities: ['image'] }
  const ids = [modelB.model, modelA.model]
  const queued = {
    id: 'job-1', status: 'QUEUED', completed: 0, total: ids.length,
    items: ids.map((model, i) => ({ model, position: i + 1, status: 'PENDING', errorCode: null })),
  }
  let scope: ReturnType<typeof effectScope>

  beforeEach(() => {
    scope = effectScope()
    store.p6 = true
    modelState.catalog = [modelA, plain, image]
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k), setItem: (k: string, v: string) => storage.set(k, v) })
  })
  afterEach(() => scope.stop())

  it('隐藏模型可主动验证，无强度时忽略旧档位并省略请求字段', async () => {
    const choice = { model: plain.model, reasoningEffort: 'high' }
    expect(selection(choice, inherited)).toMatchObject({ effort: null, problem: '' })
    expect(efforts(plain)).toEqual([])
    expect(choiceBody(choice)).toEqual({ model: plain.model })
    request.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({ model: plain.model, verified: true }))
      .mockResolvedValueOnce(Response.json(auth)).mockResolvedValueOnce(Response.json([plain]))
    await modelSettings({}, choice)
    await verifyModel(plain.model)
    expect(request.mock.calls.slice(0, 2).map(([, init]) => init?.body)).toEqual(
      [JSON.stringify({ model: plain.model }), JSON.stringify({ model: plain.model })])
  })

  it('未提供默认档时允许不传强度，明确排除文本时禁止验证', async () => {
    const optional = { ...modelB, supportsReasoningEffort: true, defaultReasoningEffort: null, inputModalities: [] }
    expect(efforts(optional)).toEqual(modelB.supportedReasoningEfforts)
    expect(selection({ model: optional.model, reasoningEffort: null }, inherited, [optional]).problem).toBe('')
    expect(modelStatus(image)).toBe('不支持文本')
    expect(modelStatus({ ...plain, availability: 'TEMPORARILY_UNAVAILABLE' })).toBe('暂时不可用')
    expect(selection({ model: image.model, reasoningEffort: null }).problem).toContain('文本')
    await verifyModel(image.model)
    expect(request).not.toHaveBeenCalled()
    for (const list of [[], [''], ['missing'], [plain.model, plain.model], [image.model]]) expect(validCandidates(list)).toBe(false)
  })

  it.each(['COMPLETED', 'STOPPED', 'INTERRUPTED'])('刷新后按 ID 恢复，%s 后补读账号和目录并停止轮询', async status => {
    vi.useFakeTimers()
    request.mockResolvedValueOnce(Response.json(queued, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ ...queued, status: 'RUNNING' }))
      .mockResolvedValueOnce(Response.json({ ...queued, status, completed: 2 }))
      .mockResolvedValueOnce(Response.json(auth)).mockResolvedValueOnce(Response.json([plain, modelA]))
    const original = scope.run(useModelBatch)!
    await Promise.all([original.submit(ids), original.submit(ids)])
    expect(request.mock.calls[0][1]?.body).toBe(JSON.stringify({ models: ids }))
    scope.stop()
    scope = effectScope()
    const restored = scope.run(useModelBatch)!
    await vi.advanceTimersByTimeAsync(10000)
    expect(restored.job?.status).toBe(status)
    expect(restored.active).toBe(false)
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      origin + '/api/models/verify-batch', origin + '/api/models/verification-jobs/job-1',
      origin + '/api/models/verification-jobs/job-1', origin + '/api/auth/status', origin + '/api/models',
    ])
  })

  it('P5 和额度不足时不批量验证，提交超时只补读，禁止重复推理', async () => {
    store.p6 = false
    const batch = scope.run(useModelBatch)!
    await batch.submit(ids)
    store.p6 = true
    store.auth = { ...auth, status: 'USAGE_LIMIT' }
    await batch.submit(ids)
    expect(request).not.toHaveBeenCalled()
    store.auth = auth
    request.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(Response.json(auth))
      .mockResolvedValueOnce(Response.json([plain]))
    await batch.submit(ids)
    expect(batch.error).toContain('切勿重复提交')
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET'])
  })
})

describe('P5 模型设置和任务覆盖', () => {
  it('选项用 model 标识，账号已就绪也不能推断另一个模型已验证', () => {
    expect(selection({ model: 'row-b', reasoningEffort: null }, inherited).problem).toContain('目录')
    const next = selection({ model: 'model-b', reasoningEffort: null }, inherited)
    expect(next.entry?.verified).toBe(false)
    expect(next.effort).toBe('low')
    expect(selection({ model: 'model-a', reasoningEffort: null }, inherited).effort).toBe('high')
  })

  it('允许未单独列出的默认档，拒绝目录不支持的强度', () => {
    expect(efforts(modelB).map(item => item.reasoningEffort)).toEqual(['low', 'high'])
    expect(selection({ model: 'model-b', reasoningEffort: 'medium' }, inherited).problem).toContain('强度')
    expect(selection({ model: null, reasoningEffort: 'medium' }, inherited).problem).toBe('')
  })

  it('未覆盖时不扩展普通请求，单次仅指定强度时不固化继承来的模型', () => {
    expect(choiceBody(emptyChoice())).toEqual({})
    expect(choiceBody({ model: null, reasoningEffort: 'high' })).toEqual({ reasoningEffort: 'high' })
    expect(choiceBody({ model: 'model-b', reasoningEffort: null })).toEqual({ model: 'model-b' })
  })

  it('会话设置才带角色头，完整替换只提交当前层原始值和空值', async () => {
    const saved = { model: null, reasoningEffort: 'high', effective: inherited }
    request.mockImplementation(async () => Response.json(saved))
    await modelSettings({})
    await modelSettings({ agentId: 'a' }, emptyChoice())
    await modelSettings({ agentId: 'a', conversationId: '001' }, saved)
    expect(request.mock.calls.map(([url, init]) => [url, init?.method, init?.headers, init?.body])).toEqual([
      [origin + '/api/model-settings', 'GET', {}, undefined],
      [origin + '/api/agents/a/model-settings', 'PUT', { 'Content-Type': 'application/json' }, JSON.stringify(emptyChoice())],
      [origin + '/api/conversations/001/model-settings', 'PUT', { 'Content-Type': 'application/json', 'X-Agent-Id': 'a' },
        JSON.stringify({ model: null, reasoningEffort: 'high' })],
    ])
  })
})

describe('P5 主动验证', () => {
  it('读取和刷新目录均不验证，明确旧版和离线账号不调用模型接口', async () => {
    request.mockImplementation(async () => Response.json([modelA, modelB]))
    await loadCatalog()
    await loadCatalog(true)
    store.p5 = false
    await loadCatalog()
    store.p5 = true
    store.auth = undefined
    await loadCatalog()
    expect(request.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [origin + '/api/models', 'GET'], [origin + '/api/models/refresh', 'POST'],
    ])
    expect(modelState.catalog).toEqual([])
  })

  it('验证防止并发重复提交，成功补读两项模型状态，单改强度不再验证', async () => {
    request.mockResolvedValueOnce(Response.json({ ...auth, model: modelB.model, verified: true }))
      .mockResolvedValueOnce(Response.json(auth))
      .mockResolvedValueOnce(Response.json([modelA, { ...modelB, verified: true }]))
    await Promise.all([verifyModel(modelB.model, 'low'), verifyModel(modelB.model, 'low')])
    await verifyModel(modelB.model, 'high')
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      origin + '/api/models/verify', origin + '/api/auth/status', origin + '/api/models',
    ])
    expect(request.mock.calls[0][1]?.body).toEqual(JSON.stringify({ model: 'model-b', reasoningEffort: 'low' }))
    expect(modelState.catalog.every(m => m.verified)).toBe(true)
  })

  it('超时后只读补查，不重发推理或清除暂选模型', async () => {
    modelState.overrides['a/c'] = { model: 'model-b', reasoningEffort: null }
    request.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(Response.json(auth))
      .mockResolvedValueOnce(Response.json([modelA, modelB]))
    await expect(verifyModel(modelB.model, 'high')).rejects.toMatchObject({ status: 0 })
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET'])
    expect(modelState.overrides['a/c'].model).toBe(modelB.model)
    expect(modelState.verifying).toBe('')
  })
})
