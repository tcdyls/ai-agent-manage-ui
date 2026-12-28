<script setup lang="ts">
import { computed } from 'vue'
import { canReadModels, modelState, selection, verifyModel } from './models'
import { notify, store } from './store'

const props = defineProps<{ model?: string | null, effort?: string | null, disabled?: boolean }>()
const error = computed(() => modelState.verificationError?.model === props.model ? modelState.verificationError?.message : '')
const current = computed(() => selection({ model: props.model ?? null, reasoningEffort: props.effort ?? null }))
const needed = computed(() => canReadModels.value && current.value.entry && !current.value.problem &&
  (!current.value.entry.verified || store.auth?.status === 'USAGE_LIMIT'))

async function verify() {
  const { entry, effort } = current.value
  if (!entry || !needed.value || props.disabled || modelState.loading || modelState.verifying || modelState.batchActive) return
  try {
    await verifyModel(entry.model, effort)
    notify(entry.displayName + ' 验证完成')
  } catch (cause) {
    if (!error.value) notify((cause as Error).message, true)
  }
}
</script>

<template>
  <div class="model-verify" v-if="needed">
    <button type="button" class="btn" aria-label="验证所选模型" :title="'验证 ' + current.entry?.displayName"
      :disabled="disabled || modelState.loading || !!modelState.verifying || modelState.batchActive" @click="verify">
      {{ modelState.verifying === model ? '验证中…' : '验证所选模型' }}
    </button>
    <small>{{ modelState.batchActive ? '请先在平台模型设置中查看批量验证进度' : '会消耗一次推理额度' }}</small>
    <span v-if="error" role="alert">{{ error }}</span>
  </div>
</template>

<style scoped>
.model-verify { display:flex; align-items:center; flex-wrap:wrap; gap:6px }
.model-verify .btn { height:30px; padding:0 10px; font-size:12px; color:var(--deep) }
.model-verify small { color:var(--sub) }
.model-verify span { color:#9b3e20; font-size:12px; overflow-wrap:anywhere }
</style>
