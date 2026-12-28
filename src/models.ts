import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { api, ApiError } from './api'
import { refreshAuth, showError, store } from './store'

interface Effort {
  reasoningEffort: string
  description: string
}
export interface ModelEntry {
  id: string
  model: string
  displayName: string
  description: string
  isDefault: boolean
  supportedReasoningEfforts: Effort[]
  defaultReasoningEffort: string | null
  inputModalities?: string[]
  hidden?: boolean
  supportsReasoningEffort?: boolean
  availability?: 'AVAILABLE' | 'UNVERIFIED' | 'UNAVAILABLE' | 'TEMPORARILY_UNAVAILABLE' | 'UNSUPPORTED_INPUT'
  verified: boolean
}
export interface ModelChoice {
  model: string | null
  reasoningEffort: string | null
}
export interface Selection {
  model: string
  reasoningEffort: string | null
  modelSource: string
  reasoningEffortSource: string | null
}
export interface Settings extends ModelChoice { effective: Selection }
export interface ModelScope { agentId?: string, conversationId?: string }
export const sourceNames: Record<string, string> = {
  PLATFORM: '平台', AGENT: '智能体', CONVERSATION: '会话', TASK: '本次任务', MODEL_DEFAULT: '模型默认',
}
export const modelState = reactive({
  catalog: [] as ModelEntry[],
  loading: false,
  error: '',
  verifying: '',
  batchActive: false,
  verificationError: null as null | { model: string, message: string },
  revision: 0,
  overrides: {} as Record<string, ModelChoice>,
})

export const canReadModels = computed(() => store.p5 === true && !!store.auth?.loggedIn &&
  store.auth.planAuthorized && ['READY', 'UNVERIFIED', 'USAGE_LIMIT'].includes(store.auth.status))

export function emptyChoice(): ModelChoice {
  return { model: null, reasoningEffort: null }
}

export function modelName(model: string) {
  return modelState.catalog.find(entry => entry.model === model)?.displayName || model
}

// P5 目录可能未声明输入能力。只有明确排除文本的模型才禁止使用。
export function supportsText(entry: ModelEntry) {
  return entry.availability !== 'UNSUPPORTED_INPUT' && (!entry.inputModalities?.length || entry.inputModalities.includes('text'))
}

export function modelStatus(entry: ModelEntry) {
  if (!supportsText(entry)) return '不支持文本'
  if (entry.availability === 'TEMPORARILY_UNAVAILABLE') return '暂时不可用'
  if (entry.availability === 'UNAVAILABLE') return '不可用'
  return entry.verified ? '已验证' : '未验证'
}

// 新建会话和单次提交仅携带明确选择的值，继承时不发送任何模型字段。
export function choiceBody(choice: ModelChoice) {
  const entry = modelState.catalog.find(m => m.model === choice.model)
  return {
    ...(choice.model ? { model: choice.model } : {}),
    ...(entry?.supportsReasoningEffort !== false && choice.reasoningEffort ? { reasoningEffort: choice.reasoningEffort } : {}),
  }
}

export function efforts(entry?: ModelEntry) {
  if (!entry || entry.supportsReasoningEffort === false) return []
  const list = entry.supportedReasoningEfforts
  // 客户端目录可能没有把默认档再列入可选项。
  return !entry.defaultReasoningEffort || list.some(item => item.reasoningEffort === entry.defaultReasoningEffort)
    ? list : [{ reasoningEffort: entry.defaultReasoningEffort, description: '' }, ...list]
}

export function selection(choice: ModelChoice, inherited?: Selection, catalog = modelState.catalog) {
  const model = choice.model ?? inherited?.model
  const entry = catalog.find(item => item.model === model)
  const noEffort = entry?.supportsReasoningEffort === false
  const baseEffort = noEffort ? null : model === inherited?.model ? inherited?.reasoningEffort : entry?.defaultReasoningEffort
  const effort = noEffort ? null : choice.reasoningEffort ?? baseEffort
  const problem = model && !entry ? '所选模型不在当前目录中，请重新选择。'
    : entry && !supportsText(entry) ? '该模型不支持文本，请重新选择。'
    : entry && effort && !efforts(entry).some(o => o.reasoningEffort === effort) ? '推理强度不受当前模型支持，请重新选择。' : ''
  return { entry, effort, baseEffort, problem }
}

let catalogRequest = 0
// 刷新或重连只读取目录。若授权在途中发生变化，丢弃上一代目录及验证状态。
export async function loadCatalog(force = false) {
  const current = ++catalogRequest
  modelState.error = ''
  modelState.loading = canReadModels.value
  if (!canReadModels.value) {
    modelState.catalog = []
    modelState.verificationError = null
    return
  }
  try {
    const entries = await (force ? api<ModelEntry[]>('/api/models/refresh', { method: 'POST' })
      : api<ModelEntry[]>('/api/models'))
    if (current !== catalogRequest) return
    // 空工作台没有助手或项目可供能力探测，仍可通过 P6 目录进入平台批量验证。
    if (store.p6 == null && !store.agents.length && !store.projects.length &&
        entries.some(entry => entry.availability && entry.supportsReasoningEffort != null)) store.p6 = true
    modelState.catalog = entries
    if (entries.some(m => m.model === modelState.verificationError?.model && m.verified)) modelState.verificationError = null
    if (!entries.length) modelState.error = '没有可用的模型，请刷新目录。'
  } catch (cause) {
    if (current !== catalogRequest) return
    modelState.error = (cause as Error).message
    modelState.catalog = []
  } finally {
    if (current === catalogRequest) {
      modelState.loading = false
      modelState.revision++
    }
  }
}

export async function verifyModel(model: string, reasoningEffort: string | null = null) {
  if (modelState.verifying || modelState.batchActive || modelState.loading || !canReadModels.value) return
  const { entry, problem } = selection({ model, reasoningEffort })
  if (!entry || problem || (entry.verified && store.auth?.status !== 'USAGE_LIMIT')) return
  modelState.verifying = model
  modelState.verificationError = null
  try {
    const result = await api<{ model: string, verified: boolean }>('/api/models/verify', {
      method: 'POST', body: choiceBody({ model, reasoningEffort }),
    })
    if (!result.verified || result.model !== model) throw new Error('验证结果与所选模型不一致，请重新核对目录。')
  } catch (cause) {
    // 补读目录会临时卸载验证入口。按模型保留提示，用户切回时仍可核对失败原因。
    modelState.verificationError = { model, message: (cause as Error).message }
    throw cause
  } finally {
    // 超时也只重查实际状态，绝不自动发起第二次验证。
    await refreshAuth().catch(showError)
    await loadCatalog()
    modelState.verifying = ''
  }
}

export function modelSettings(scope: ModelScope, input?: ModelChoice, inherited?: Selection) {
  const { agentId, conversationId } = scope
  const prefix = conversationId ? '/conversations/' + encodeURIComponent(conversationId)
    : agentId ? '/agents/' + encodeURIComponent(agentId) : ''
  // PUT 替换当前层，省略强度也表示清除覆盖。不能把 effective 中的继承值写回。
  const noEffort = input && selection(input, inherited).entry?.supportsReasoningEffort === false
  return api<Settings>('/api' + prefix + '/model-settings', {
    agentId: conversationId ? agentId : undefined,
    ...(input ? { method: 'PUT', body: { model: input.model, reasoningEffort: noEffort ? undefined : input.reasoningEffort } } : {}),
  })
}

// 仅在有可见的设置面板、编辑器或任务预览时补查对应作用域。
export function useSettings(scope: () => ModelScope | undefined) {
  const data = shallowRef<Settings>()
  const error = ref('')
  const invalid = ref(false)
  const loading = ref(false)
  watch([scope, canReadModels, () => modelState.revision], async ([owner, allowed], _, clean) => {
    let current = true
    clean(() => { current = false })
    data.value = undefined
    error.value = ''
    invalid.value = false
    loading.value = !!owner && allowed && !!modelState.catalog.length
    if (!owner || !loading.value) return
    try {
      const result = await modelSettings(owner)
      if (current) data.value = result
    } catch (cause) {
      if (current) {
        error.value = (cause as Error).message
        // 目录中失效的默认值可以由本层重新选择的合法模型覆盖。
        invalid.value = cause instanceof ApiError && ['MODEL_NOT_FOUND', 'UNSUPPORTED_REASONING_EFFORT', 'UNSUPPORTED_INPUT'].includes(cause.code)
      }
    } finally {
      if (current) loading.value = false
    }
  }, { immediate: true })
  return { data, loading, invalid, error }
}

// 交接、续接和手动分析均创建独立会话，使用目标角色模型，不继承来源会话设置。
export function useDerivedModel(agent: () => string | null | undefined) {
  const owner = computed(agent)
  const { data, loading, error } = useSettings(() => owner.value ? { agentId: owner.value } : undefined)
  const effective = computed(() => data.value?.effective)
  const issue = computed(() => {
    if (store.p5 === false || !owner.value) return ''
    if (!canReadModels.value) return '请先检查账号授权和本机服务状态。'
    if (loading.value || modelState.loading) return '正在核对目标智能体的默认模型…'
    if (error.value || modelState.error) return error.value || modelState.error
    const { entry, problem } = selection(emptyChoice(), effective.value)
    if (problem || !entry) return problem || '请核对目标智能体的模型设置。'
    return store.auth?.status === 'READY' && entry.verified ? '' : '请先验证目标智能体的默认模型 ' + entry.displayName
  })
  return { effective, issue }
}
