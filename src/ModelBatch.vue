<script setup lang="ts">
import { computed, ref } from 'vue'
import { ListChecks } from 'lucide-vue-next'
import { validCandidates, type useModelBatch } from './modelBatch'
import { modelName, modelState, modelStatus, supportsText } from './models'
import { store } from './store'

const props = defineProps<{ batch: ReturnType<typeof useModelBatch> }>()
const selected = ref<string[]>([])
const stage = ref<'closed' | 'select' | 'confirm'>('closed')
const valid = computed(() => validCandidates(selected.value))
const available = computed(() => props.batch.job?.items.filter(item => item.status === 'AVAILABLE').length)
const labels = {
  QUEUED: '排队中', RUNNING: '验证中', COMPLETED: '已完成', STOPPED: '已停止', INTERRUPTED: '已中断',
  PENDING: '等待中', AVAILABLE: '可用', UNAVAILABLE: '不可用', TEMPORARILY_UNAVAILABLE: '暂时不可用', SKIPPED: '已跳过',
}

async function confirm() {
  if (stage.value !== 'confirm' || !valid.value || !props.batch.canSubmit) return
  if (await props.batch.submit([...selected.value])) {
    stage.value = 'closed'
    selected.value = []
  } else {
    stage.value = 'select'
  }
}
</script>

<template>
  <section class="batch" aria-label="模型批量验证">
    <div class="batch-row">
      <button v-if="stage === 'closed'" type="button" class="btn" :disabled="!batch.canSubmit || !modelState.catalog.length"
        @click="stage = 'select'"><ListChecks :size="15"/>批量验证模型</button>
      <strong v-else>{{ stage === 'select' ? '选择要验证的模型' : '核对验证清单' }}</strong>
      <small v-if="stage === 'closed'">每个模型尝试一次推理</small>
      <button v-else type="button" class="btn" :disabled="batch.sending" @click="stage = 'closed'; selected = []">取消</button>
    </div>
    <p v-if="store.auth?.status === 'USAGE_LIMIT'">额度恢复后，请先单独验证一个模型。</p>
    <p v-if="batch.storageWarning">{{ batch.storageWarning }}</p>
    <div v-if="batch.error" class="editor-alert" role="alert">
      {{ batch.error }}
      <button v-if="batch.jobId && batch.active" type="button" class="btn" :disabled="batch.reading" @click="batch.read">重新查询进度</button>
    </div>
    <template v-if="stage === 'select'">
      <div class="candidates">
        <label v-for="entry in modelState.catalog" :key="entry.model">
          <input type="checkbox" v-model="selected" :value="entry.model" :aria-label="'选择模型 ' + entry.model"
            :disabled="!supportsText(entry) || !batch.canSubmit">
          <span>{{ entry.displayName }}{{ entry.hidden ? ' · 隐藏' : '' }}<small>{{ entry.model }}</small></span>
          <small>{{ modelStatus(entry) }}</small>
        </label>
      </div>
      <div class="batch-row">
        <span>已选 {{ selected.length }} 个模型</span>
        <button type="button" class="btn" :disabled="!valid || !batch.canSubmit" @click="stage = 'confirm'">核对清单</button>
      </div>
    </template>
    <template v-else-if="stage === 'confirm'">
      <p class="editor-alert">将依次验证以下 {{ selected.length }} 个模型，每个模型尝试一次真实推理，可能消耗套餐额度。关闭窗口不会取消已提交的作业。</p>
      <div v-for="id in selected" :key="id">{{ modelName(id) }} · {{ id }}</div>
      <p v-if="!valid">目录已变化，请返回重新选择。</p>
      <div class="batch-row">
        <button type="button" class="btn" :disabled="batch.sending" @click="stage = 'select'">返回选择</button>
        <button type="button" class="btn primary" :disabled="!valid || !batch.canSubmit" @click="confirm">
          {{ batch.sending ? '正在提交…' : '确认批量验证' }}
        </button>
      </div>
    </template>
    <div v-else-if="batch.job" class="batch-progress" aria-live="polite">
      <strong>批量验证 · {{ labels[batch.job.status] }}</strong>
      <div>已处理 {{ batch.job.completed }} / {{ batch.job.total }} · 可用 {{ available }} 个</div>
      <progress :value="batch.job.completed" :max="batch.job.total"/>
      <div v-if="batch.job.errorCode" class="editor-alert">{{ batch.job.errorCode }}</div>
      <div v-for="item in batch.job.items" :key="item.position" class="batch-row">
        <span>{{ item.model }}<small v-if="item.errorCode">{{ item.errorCode }}</small></span>
        <b :class="{ passed: item.status === 'AVAILABLE' }">{{ labels[item.status] }}</b>
      </div>
      <small>作业编号 {{ batch.job.id }} · 结果仅代表验证时的账号状态</small>
    </div>
    <small v-else-if="batch.reading">正在恢复验证进度…</small>
  </section>
</template>

<style scoped>
.batch,.batch-progress { display:grid; gap:9px; min-width:0; font-size:13px; overflow-wrap:anywhere }
.batch { border-bottom:1px solid var(--line); padding-bottom:14px }
.batch-row,.candidates label { display:flex; align-items:center; gap:8px; justify-content:space-between }
.batch .btn { font-size:13px; height:32px; padding:0 10px; flex:none }
.batch-row span,.candidates span { flex:1; min-width:0 }
.batch-row b { font-weight:500; flex:none }
.batch small { display:block; font-size:12px }
.candidates { max-height:32dvh; overflow:auto; scrollbar-width:thin }
.candidates label { padding:8px; cursor:pointer; border-radius:8px }
.candidates label:hover { background:var(--tint) }
.candidates input,.batch progress { accent-color:var(--deep) }
.batch progress { width:100%; height:6px }
.passed { color:var(--green) }
</style>
