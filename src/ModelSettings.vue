<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { RefreshCw, X } from 'lucide-vue-next'
import ModelFields from './ModelFields.vue'
import ModelVerify from './ModelVerify.vue'
import ModelBatch from './ModelBatch.vue'
import { useModelBatch } from './modelBatch'
import {
  canReadModels, emptyChoice, loadCatalog, modelSettings, modelState, selection, sourceNames, useSettings,
  type ModelScope,
} from './models'
import { notify, store } from './store'

const dialog = ref<HTMLDialogElement>()
const batch = useModelBatch()
const scope = shallowRef<ModelScope>()
const draft = ref(emptyChoice())
const saving = ref(false)
const error = ref('')
const edited = ref(false)
const agent = computed(() => store.agents.find(a => a.id === scope.value?.agentId))
const conversation = computed(() => scope.value?.agentId ?
  store.conversations[scope.value.agentId]?.find(c => c.id === scope.value?.conversationId) : undefined)
const title = computed(() => scope.value?.conversationId ? '会话' : scope.value?.agentId ? '智能体' : '平台')
const { data, loading, invalid, error: readError } = useSettings(() => scope.value)
const parent = useSettings(() => {
  if (!scope.value?.agentId) return
  return scope.value.conversationId ? { agentId: scope.value.agentId } : {}
})
const disabled = computed(() => !!conversation.value?.archived || saving.value || loading.value || parent.loading.value ||
  modelState.loading || !!modelState.verifying || (!data.value && !invalid.value))
const effective = computed(() => data.value?.effective)
const effectiveEntry = computed(() => modelState.catalog.find(m => m.model === effective.value?.model))
// 平台自身覆盖了模型时，前端无法推测启动参数。清空后以保存响应为准。
const inherited = computed(() => scope.value?.agentId ? parent.data.value?.effective :
  data.value && !data.value.model ? { ...data.value.effective, reasoningEffort:
    effectiveEntry.value?.defaultReasoningEffort ?? null } : undefined)
const current = computed(() => selection(draft.value, inherited.value))

// 授权改变、SSE 重连时只读补查。未提交的本次任务选择按助手和会话隔离。
watch([() => store.p5, () => store.auth?.status, () => store.modelRevision], () => { void loadCatalog() }, { immediate: true })
watch(() => store.agents, agents => {
  if (scope.value?.agentId && !agent.value) dialog.value?.close()
  for (const key of Object.keys(modelState.overrides)) {
    if (!agents.some(a => key.startsWith(a.id + '/'))) delete modelState.overrides[key]
  }
})
watch(data, value => {
  if (value && !edited.value) draft.value = { model: value.model, reasoningEffort: value.reasoningEffort }
})

function open(agentId?: string, conversationId?: string) {
  if (!store.p5 || dialog.value?.open) return
  error.value = ''
  edited.value = false
  draft.value = emptyChoice()
  scope.value = { agentId, conversationId }
  dialog.value?.showModal()
}
defineExpose({ open })
async function save() {
  const owner = scope.value
  if (disabled.value || !owner || !canReadModels.value || current.value.problem) return
  saving.value = true
  error.value = ''
  try {
    await modelSettings(owner, draft.value, inherited.value)
    modelState.revision++
    if (scope.value !== owner) return
    dialog.value?.close()
    notify(title.value + '模型设置已保存')
  } catch (cause) {
    error.value = (cause as Error).message
    await loadCatalog()
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" class="orbit-editor model-settings" aria-label="模型设置"
    @close="scope = undefined" @cancel="saving && $event.preventDefault()">
    <form v-if="scope" @submit.prevent="save">
      <header>
        <h2>{{ title }}模型设置</h2>
        <button type="button" class="icon-btn" aria-label="关闭模型设置" :disabled="saving" @click="dialog?.close()"><X :size="17"/></button>
      </header>
      <div class="editor-body">
        <div class="ms-top">
          <strong>{{ agent ? agent.name + (conversation ? ' · ' + conversation.title : '') : '所有智能体的默认设置' }}</strong>
          <button class="btn" type="button" :disabled="!canReadModels || modelState.loading || saving || !!modelState.verifying"
            @click="loadCatalog(true)"><RefreshCw :size="14"/>刷新目录</button>
        </div>
        <ModelBatch v-if="store.p6 && !scope.agentId" :batch="batch" />
        <p v-if="!canReadModels" class="editor-alert">请在账号与授权中连接 ChatGPT 并取得套餐权限。</p>
        <p v-else-if="modelState.loading || loading" class="ms-note">正在读取模型和设置…</p>
        <div v-else-if="effective" class="ms-current">
          <small>当前生效</small>
          <div>模型 <b>{{ effectiveEntry?.displayName || effective.model }}</b>
            <small>来自{{ sourceNames[effective.modelSource] ?? effective.modelSource }}</small>
          </div>
          <div v-if="effectiveEntry?.supportsReasoningEffort !== false">推理强度 <b>{{ effective.reasoningEffort || '未指定' }}</b>
            <small v-if="effective.reasoningEffortSource">来自{{ sourceNames[effective.reasoningEffortSource] ?? effective.reasoningEffortSource }}</small>
          </div>
        </div>
        <p v-if="error || modelState.error || readError || current.problem" role="alert" class="editor-alert">
          {{ error || modelState.error || readError || current.problem }}
        </p>
        <ModelFields v-model="draft" :base="inherited" :disabled="disabled" @update:model-value="edited = true; error = ''" />
        <p v-if="conversation?.archived" class="ms-note">已归档的会话仅可查看模型设置。</p>
        <p v-else class="ms-note">
          {{ scope.conversationId ? '留空时沿用智能体设置。' : scope.agentId ? '留空时沿用平台设置。' : '留空时采用后端配置或目录默认值。' }}
          {{ current.entry?.supportsReasoningEffort === false ? '所选模型不支持推理强度。' : '切换模型后采用新模型的默认强度，没有默认档时可留空。' }}已提交的任务保持原设置。
        </p>
        <p v-if="current.entry?.description" class="ms-note">{{ current.entry.description }}</p>
        <ModelVerify :model="current.entry?.model" :effort="current.effort" :disabled="saving" />
      </div>
      <footer>
        <button type="button" class="btn" :disabled="disabled" @click="draft = emptyChoice(); edited = true; error = ''">恢复继承</button>
        <button type="submit" class="btn primary" :disabled="disabled || !canReadModels || !!current.problem">保存设置</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.ms-top,.ms-current div { display:flex; align-items:center; gap:8px; justify-content:space-between }
.ms-top strong { min-width:0; font-size:13px }
.ms-top .btn { height:32px; flex:none; padding:0 10px }
.ms-current { display:grid; gap:5px; background:var(--tint); border-radius:12px; padding:13px 15px; font-size:13px }
.ms-current div { flex-wrap:wrap; justify-content:start }
.ms-current b { color:var(--ink) }
.ms-current div small { margin-left:auto; color:var(--lav) }
.ms-note { color:var(--sub); font-size:13px; line-height:1.75 }
</style>
