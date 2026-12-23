<script setup lang="ts">
import { computed } from 'vue'
import { Pencil, Upload, Trash2, History, Sparkles, ExternalLink } from 'lucide-vue-next'
import { adviceCanBeRecorded } from './experiences'
import {
  adviceStatuses, analysisErrors, currentRisk, eventTypes, isCurrentReading, monitorTime,
  ruleStatus, states, statuses, validAdvice, type MonitorDetail, type MonitorKind,
} from './monitor'

const props = defineProps<{
  detail: MonitorDetail, kind: MonitorKind, now: number, agentName: string, enabled: boolean, syncing: boolean,
}>()
const emit = defineEmits<{
  go: [kind: MonitorKind, id: string]
  change: [action: 'pause' | 'enable' | 'disable']
  edit: [], sample: [], history: [], remove: [], analyze: [], task: [id: string], experience: [id: string]
}>()
const rule = computed(() => props.detail.rule)
const event = computed(() => props.detail.event)
const advice = computed(() => props.detail.advice)
const status = computed(() => ruleStatus(rule.value, props.now))
const current = computed(() => isCurrentReading(rule.value, props.now))
const active = computed(() => !props.syncing && props.enabled && currentRisk(props.detail, props.now))
const valid = computed(() => active.value && validAdvice(props.detail, props.now))
const adviceLabel = computed(() => {
  if (!advice.value) return ''
  if (advice.value.status === 'VALID' && !valid.value) return props.syncing ? '等待核对时效' : '已失效'
  return adviceStatuses[advice.value.status]
})
</script>

<template>
  <div class="mc-scroll mc-detail">
    <div>
      <small>{{ agentName }} · {{ rule.target }} / {{ rule.metric }}</small>
      <h2>{{ rule.name }}</h2>
      <small>规则 ID　{{ rule.id }}</small>
    </div>
    <template v-if="kind === 'rule'">
      <div class="mc-actions">
        <button class="btn primary" :disabled="!enabled || status !== 'ENABLED'" @click="emit('sample')"><Upload :size="15" />上报读数</button>
        <button class="btn" @click="emit('edit')"><Pencil :size="14" />编辑规则</button>
        <button v-if="status === 'ENABLED'" class="btn" @click="emit('change', 'pause')">暂停</button>
        <button v-else-if="status !== 'EXPIRED'" class="btn" :disabled="!enabled" @click="emit('change', 'enable')">
          {{ status === 'PAUSED' ? '恢复' : '启用' }}
        </button>
        <button v-if="status === 'ENABLED' || status === 'PAUSED'" class="btn" @click="emit('change', 'disable')">停用</button>
        <button class="btn" @click="emit('history')"><History :size="15" />查看事件历史</button>
        <button class="btn mc-remove" @click="emit('remove')"><Trash2 :size="14" />删除规则</button>
      </div>
      <p v-if="status === 'EXPIRED'" class="mc-hint">规则已到期。修改或清除停止时间后，请重新启用。</p>
      <p v-else-if="!enabled" class="mc-hint">所属智能体已停用。智能体重新启用后，仍需手动恢复规则。</p>
      <section class="mc-card">
        <div class="mc-actions">
          <span class="mc-tag">{{ statuses[status] }}</span>
          <span class="mc-tag" :data-state="rule.state">{{ states[rule.state] }}</span>
          <small>第 {{ rule.version }} 版</small>
        </div>
        <p>{{ current ? '当前读数' : '最后有效读数' }}　<b>{{ rule.value === null ? '暂无' : rule.value + ' ' + rule.unit }}</b></p>
        <p v-if="!current && rule.value !== null" class="mc-muted">此读数仅供回顾，不代表当前状态。</p>
        <p>采集于 {{ monitorTime(rule.observedAt) }} · 接收于 {{ monitorTime(rule.receivedAt) }}</p>
        <p>{{ rule.state === 'WAITING_DATA' ? '等待首条读数至' : '有效至' }} {{ monitorTime(rule.validUntil) }}</p>
        <small>采集 ID　{{ rule.sampleId ?? '—' }}<br>异常周期　{{ rule.cycleId ?? '—' }}</small>
        <pre v-if="rule.context && Object.keys(rule.context).length">{{ JSON.stringify(rule.context, null, 2) }}</pre>
        <button v-if="rule.currentEventId" class="mc-link" @click="emit('go', 'event', rule.currentEventId)">查看当前事件</button>
      </section>
    </template>
    <div v-else class="mc-actions">
      <button class="btn" @click="emit('go', 'rule', rule.id)">查看规则</button>
      <button v-if="kind === 'advice' && event" class="btn" @click="emit('go', 'event', event.id)">查看事件</button>
      <button class="btn" @click="emit('history')">查看事件历史</button>
    </div>
    <section v-if="event && kind !== 'rule'" class="mc-card">
      <div class="mc-actions">
        <span class="mc-tag" :data-state="event.type">{{ eventTypes[event.type] }}</span>
        <h3>触发时的规则版本 {{ event.ruleVersion }}</h3>
      </div>
      <p>事件 ID　{{ event.id }}</p>
      <p>异常周期　{{ event.cycleId ?? '—' }}</p>
      <p>采集 ID　{{ event.sampleId ?? '—' }} · 触发读数 {{ event.value ?? '—' }}</p>
      <p>采集于 {{ monitorTime(event.observedAt) }} · 接收于 {{ monitorTime(event.receivedAt) }}</p>
      <p>事件生成于 {{ monitorTime(event.createdAt) }} · 检测耗时 {{ event.detectionMs === null ? '—' : event.detectionMs + ' 毫秒' }}</p>
      <pre v-if="event.context && Object.keys(event.context).length">{{ JSON.stringify(event.context, null, 2) }}</pre>
    </section>
    <section v-if="advice || active" class="mc-card mc-advice">
      <div class="mc-actions">
        <h3>{{ valid ? '当前策略建议' : '分析记录' }}</h3>
        <span v-if="advice" class="mc-tag">{{ adviceLabel }}</span>
        <button v-if="active" class="btn" @click="emit('analyze')"><Sparkles :size="15" />手动分析</button>
      </div>
      <template v-if="advice">
        <small>{{ states[advice.riskLevel] }} · 触发于 {{ monitorTime(event?.createdAt ?? null) }} · 第 {{ advice.attempt }} 次分析</small>
        <div v-if="valid" class="mc-recommendation">
          <strong>{{ advice.summary }}</strong>
          <p>建议　{{ advice.recommendation }}</p>
          <p>理由　{{ advice.reason }}</p>
          <p>备选　{{ advice.alternative }}</p>
          <small>仅供判断，系统不会执行建议中的操作。</small>
        </div>
        <p v-else-if="advice.errorCode">{{ analysisErrors[advice.errorCode] || '请查看分析任务了解详情。' }}（{{ advice.errorCode }}）</p>
        <p v-else-if="advice.status === 'PENDING' || advice.status === 'GENERATING'">正在等待分析结果，状态更新后会自动刷新。</p>
        <p v-else-if="!syncing" class="mc-muted">此建议不能作为当前提示，请核对最新规则和读数。</p>
        <small>分析耗时 {{ advice.durationMs === null ? '—' : advice.durationMs + ' 毫秒' }} · 失效于 {{ monitorTime(advice.expiredAt) }}</small>
        <div class="mc-actions">
          <button v-if="kind !== 'advice'" class="mc-link" @click="emit('go', 'advice', advice.id)">查看建议详情</button>
          <button v-if="advice.taskId" class="mc-link" @click="emit('task', advice.taskId)">查看关联任务<ExternalLink :size="13" /></button>
          <button v-if="advice.taskId && adviceCanBeRecorded(advice)" class="mc-link" :disabled="syncing"
            @click="emit('experience', advice.taskId)">记录经验</button>
        </div>
      </template>
    </section>
    <section v-if="kind === 'rule'" class="mc-card">
      <h3>{{ rule.direction === 'BELOW' ? '低值预警' : '高值预警' }} · {{ rule.source }} 上报</h3>
      <p>预警 {{ rule.warningThreshold }} · 严重 {{ rule.criticalThreshold }} · 恢复 {{ rule.recoveryThreshold }}</p>
      <p>有效期 {{ rule.ttlSeconds }} 秒 · 停止时间 {{ monitorTime(rule.stopAt) }}</p>
      <p>自动分析{{ rule.autoAnalyze ? '已开启' : '已关闭' }} · 桌面提醒{{ rule.desktopEnabled ? '已开启' : '已关闭' }}</p>
      <p v-if="rule.goal">分析目标　{{ rule.goal }}</p>
      <small>更新于 {{ monitorTime(rule.updatedAt) }}</small>
    </section>
  </div>
</template>
