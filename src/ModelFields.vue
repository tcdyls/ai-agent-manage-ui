<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { ChevronDown, Cpu, Gauge } from 'lucide-vue-next'
import { canReadModels, efforts, modelState, modelStatus, selection, supportsText, useSettings, type ModelChoice, type Selection } from './models'

const choice = defineModel<ModelChoice>({ required: true })
const props = defineProps<{
  agentId?: string
  base?: Selection
  compact?: boolean
  disabled?: boolean
}>()
// 新会话尚无会话 ID，继承所选角色。其他界面由父组件提供已读取的上层设置。
const parent = useSettings(() => props.agentId ? { agentId: props.agentId } : undefined)
const inherited = computed(() => props.base ?? parent.data.value?.effective)
const current = computed(() => selection(choice.value, inherited.value))
const prefix = computed(() => props.compact ? '本次' : props.agentId ? '新会话' : '默认')
const inactive = computed(() => props.disabled || !canReadModels.value || modelState.loading || !modelState.catalog.length)
const inheritedEntry = computed(() => modelState.catalog.find(e => e.model === inherited.value?.model))

// 目录刷新或上层设置变更也可能让旧档位失效。目录加载期间保留尚未提交的选择。
watchEffect(() => {
  if (current.value.entry?.supportsReasoningEffort === false && choice.value.reasoningEffort) {
    choice.value = { model: choice.value.model, reasoningEffort: null }
  }
})

function changeModel(event: Event) {
  const model = (event.target as HTMLSelectElement).value || null
  // 即使新旧模型有同名强度，切换模型时也不把另一模型的强度套过来。
  const same = (model ?? inherited.value?.model) === current.value.entry?.model
  choice.value = { model, reasoningEffort: same ? choice.value.reasoningEffort : null }
}
function changeEffort(event: Event) {
  choice.value = { model: choice.value.model, reasoningEffort: (event.target as HTMLSelectElement).value || null }
}
</script>

<template>
  <div class="model-fields" :class="{ compact }">
    <label :class="{ overridden: choice.model }" :title="current.entry?.description">
      <template v-if="compact"><Cpu :size="14"/><span>{{ current.entry?.displayName || choice.model || '模型' }}</span><ChevronDown :size="12"/></template>
      <template v-else>模型</template>
      <select class="field" :aria-label="prefix + '模型'" :value="choice.model || ''" :disabled="inactive" @change="changeModel">
        <option value="" :disabled="inheritedEntry && !supportsText(inheritedEntry)">继承{{ inheritedEntry ? ' · ' + inheritedEntry.displayName : '默认模型' }}</option>
        <option v-if="choice.model && !current.entry" :value="choice.model" disabled>{{ choice.model }} · 不可用</option>
        <option v-for="entry in modelState.catalog" :key="entry.model" :value="entry.model" :title="entry.description" :disabled="!supportsText(entry)">
          {{ entry.displayName }}{{ entry.isDefault ? ' · 目录默认' : '' }}{{ entry.hidden ? ' · 隐藏' : '' }} · {{ modelStatus(entry) }}
        </option>
      </select>
    </label>
    <label v-if="current.entry?.supportsReasoningEffort !== false" :class="{ overridden: choice.reasoningEffort }">
      <template v-if="compact"><Gauge :size="14"/><span>{{ current.effort || '强度' }}</span><ChevronDown :size="12"/></template>
      <template v-else>推理强度</template>
      <select class="field" :aria-label="prefix + '推理强度'" :value="choice.reasoningEffort || ''"
        :disabled="inactive || !current.entry || !supportsText(current.entry)" @change="changeEffort">
        <option value="">{{ current.entry?.model === inherited?.model ? '继承' : current.baseEffort ? '模型默认' : '未指定' }}{{ current.baseEffort ? ' · ' + current.baseEffort : '' }}</option>
        <option v-if="choice.reasoningEffort && current.problem" :value="choice.reasoningEffort" disabled>{{ choice.reasoningEffort }} · 不可用</option>
        <option v-for="item in efforts(current.entry)" :key="item.reasoningEffort" :value="item.reasoningEffort">
          {{ item.reasoningEffort }}{{ item.reasoningEffort === current.entry?.defaultReasoningEffort ? ' · 默认' : '' }}{{ item.description ? ' · ' + item.description : '' }}
        </option>
      </select>
    </label>
    <small v-if="agentId && (!canReadModels || modelState.error || parent.error.value || current.problem)" class="model-field-error">
      {{ modelState.error || parent.error.value || current.problem || '登录授权后可选择模型。留空即可使用默认设置。' }}
    </small>
  </div>
</template>

<style scoped>
.model-fields { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:10px; min-width:0 }
.model-fields label { min-width:0; font-size:13px }
.model-fields label:only-of-type { grid-column:1/-1 }
.model-fields select { display:block; margin-top:6px; width:100%; text-overflow:ellipsis }
.model-field-error { grid-column:1/-1 }
.compact { display:flex; gap:3px; max-width:100%; min-width:0 }
.compact label { position:relative; padding:5px 6px; display:flex; align-items:center; gap:4px; border-radius:8px; color:var(--sub); font-size:12px; min-width:0 }
.compact label:hover,.compact label:focus-within { background:var(--tint) }
.compact label:focus-within { outline:2px solid #e65a3455 }
.compact label.overridden { background:var(--peach); color:var(--deep) }
.compact span { display:block; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; max-width:145px }
.compact select { position:absolute; inset:0; width:100%; height:100%; margin:0; opacity:0; cursor:pointer }
.compact select:disabled { cursor:default }
@media (max-width:480px) { .model-fields:not(.compact) { grid-template-columns:minmax(0,1fr) } }
</style>
