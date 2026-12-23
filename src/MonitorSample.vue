<script setup lang="ts">
import { reactive, ref } from 'vue'
import { monitorTime, ruleStatus, sampleBody, states, type MonitorRule, type Receipt } from './monitor'
import { submitSample } from './monitorApi'

const props = defineProps<{ rule: MonitorRule, now: number, busy: boolean }>()
const emit = defineEmits<{ cancel: [], busy: [value: boolean], refresh: [], event: [id: string] }>()
const version = props.rule.version
const fresh = () => ({ eventId: crypto.randomUUID() as string, observedAt: '' as string | number, value: '' as string | number, context: '' })
const form = reactive(fresh())
const receipt = ref<Receipt>()
const error = ref('')

function reset() {
  Object.assign(form, fresh())
  receipt.value = undefined
  error.value = ''
}

async function submit() {
  if (props.busy || version !== props.rule.version) return
  error.value = ''
  receipt.value = undefined
  try {
    const body = sampleBody(form, Date.now())
    // 请求超时或重复提交时保留原始采集时间与 ID，只有新读数才重新生成。
    form.observedAt = body.observedAt
    emit('busy', true)
    receipt.value = await submitSample(props.rule, body)
    emit('refresh')
  } catch (cause) {
    error.value = (cause as Error).message
    if (props.busy) emit('refresh')
  } finally {
    emit('busy', false)
  }
}
</script>

<template>
  <form class="monitor-sample-form" @submit.prevent="submit">
    <div class="mc-scroll mc-fields">
      <h3 class="mc-full">{{ rule.name }} · {{ rule.metric }}{{ rule.unit ? '（' + rule.unit + '）' : '' }}</h3>
      <p class="mc-full mc-hint">每次采集使用新 ID。重试时保留原 ID 和时间，重复读数不会延长有效期。{{ rule.autoAnalyze ? '当前规则开启了自动分析，异常时可能消耗套餐额度。' : '' }}</p>
      <label class="mc-full">采集 ID<input v-model="form.eventId" name="eventId" class="field" maxlength="128" required /></label>
      <label>读数<input v-model.number="form.value" name="value" class="field" type="number" step="any" required /></label>
      <label>采集时间（毫秒）<input v-model.number="form.observedAt" name="observedAt" class="field" type="number" min="1" placeholder="留空取提交时间" /></label>
      <label class="mc-full">上下文（选填）
        <textarea v-model="form.context" name="context" class="field" rows="3" placeholder='{"人数":3,"可返程":true}' />
      </label>
      <small class="mc-full">最多 32 项扁平 JSON。内容可能参与模型分析，请勿包含凭据。</small>
      <section v-if="receipt" class="mc-full mc-card monitor-receipt" role="status">
        <h3>{{ receipt.duplicate ? '重复读数，未延长有效期' : '已接收读数' }} · {{ states[receipt.state] }}</h3>
        <p>读数 {{ receipt.value ?? '—' }} · 有效至 {{ monitorTime(receipt.validUntil) }}</p>
        <p>采集于 {{ monitorTime(receipt.observedAt) }} · 接收于 {{ monitorTime(receipt.receivedAt) }}</p>
        <p>异常周期　{{ receipt.cycleId ?? '—' }}</p>
        <p>当前风险事件　{{ receipt.currentEventId ?? '—' }}</p>
        <button v-if="receipt.eventId" type="button" class="mc-link" @click="emit('event', receipt.eventId)">查看新事件 {{ receipt.eventId }}</button>
        <p v-else>本次未产生新事件。</p>
      </section>
    </div>
    <p v-if="version !== rule.version || ruleStatus(rule, now) !== 'ENABLED'" class="mc-error" role="alert">规则已变更或停止接收，请返回规则详情。</p>
    <p v-else-if="error" class="mc-error" role="alert">{{ error }}</p>
    <footer>
      <button type="button" class="btn" :disabled="busy" @click="emit('cancel')">返回规则</button>
      <button type="button" class="btn" :disabled="busy" @click="reset">新读数</button>
      <button type="submit" class="btn primary" :disabled="busy || version !== rule.version || ruleStatus(rule, now) !== 'ENABLED'">提交读数</button>
    </footer>
  </form>
</template>
