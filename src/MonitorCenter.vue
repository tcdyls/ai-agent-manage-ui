<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch, watchEffect } from 'vue'
import { Activity, ArrowLeft, ChevronLeft, ChevronRight, Plus, RefreshCw, X } from 'lucide-vue-next'
import MonitorRuleForm from './MonitorRuleForm.vue'
import MonitorSample from './MonitorSample.vue'
import MonitorDetailPanel from './MonitorDetail.vue'
import { modelName, useDerivedModel } from './models'
import ModelVerify from './ModelVerify.vue'
import { ApiError } from './api'
import { refreshMonitors, refreshNotifications, store } from './store'
import {
  adviceStatuses, currentRisk, eventTypes, isCurrentReading, kinds, monitorTime, ruleStatus, states, statuses,
  type MonitorDetail, type MonitorKind, type MonitorRule, type MonitorTarget,
} from './monitor'
import { analyze, changeRule, deleteRule, loadRule, monitorDetail, monitorPage } from './monitorApi'
import './monitor.css'

const emit = defineEmits<{
  task: [agentId: string, conversationId: string, taskId: string]
  experience: [agentId: string, taskId: string]
}>()
const dialog = ref<HTMLDialogElement>()
const confirm = ref<HTMLDialogElement>()
const action = ref<'delete' | 'analyze'>()
const pendingEventId = ref('')
const view = ref<'closed' | 'list' | 'detail' | 'create' | 'edit' | 'sample'>('closed')
const tab = ref<MonitorKind>('rule')
const target = shallowRef<MonitorTarget>()
const detail = shallowRef<MonitorDetail>()
const editing = shallowRef<MonitorRule>()
const result = shallowRef<Awaited<ReturnType<typeof monitorPage>>>()
const page = ref(1)
const pages = computed(() => Math.max(1, Math.ceil((result.value?.data.total ?? 0) / 20)))
const filters = reactive({ agentId: '', status: '', state: '', type: '', ruleId: '', eventId: '' })
const scoped = ref(false)
const error = ref('')
const note = ref('')
const busy = ref(false)
const loading = ref(false)
const now = ref(Date.now())
const agents = computed(() => Object.fromEntries(store.agents.map(a => [a.id, a])))
const labels = computed(() => Object.fromEntries(store.agents.map(a => [
  a.id, store.agents.some(b => a.id !== b.id && a.name === b.name) ? a.name + ' · ' + a.id.slice(0, 6) : a.name,
])))
const owner = computed(() => target.value && agents.value[target.value.agentId])
const { effective: targetModel, issue: modelIssue } = useDerivedModel(() =>
  action.value === 'analyze' ? target.value?.agentId : undefined)
const sameRisk = computed(() => owner.value?.enabled && detail.value &&
  pendingEventId.value === detail.value.event?.id && currentRisk(detail.value, now.value))
const title = computed(() => ({
  closed: '', list: '监控中心', detail: target.value ? kinds[target.value.kind] + '详情' : '',
  create: '新建规则', edit: '编辑规则', sample: '上报读数',
})[view.value])

let version = 0
// 后端不会对同级读数逐条推送。已知有效期一到先撤下旧提示，再按需重读详情。
watchEffect(cleanup => {
  if (view.value === 'closed' || view.value === 'create') return
  const rules = detail.value ? [detail.value.rule] : result.value?.kind === 'rule' ? result.value.data.items : []
  const deadlines = rules.flatMap(rule => [rule.stopAt, rule.validUntil])
    .filter((time): time is number => time !== null && time > now.value)
  if (!deadlines.length) return
  const next = Math.min(...deadlines)
  const timer = window.setTimeout(() => {
    now.value = Date.now()
    if (now.value >= next && view.value === 'detail' && !document.hidden) void load()
  }, Math.min(86400000, Math.max(1, next - Date.now())))
  cleanup(() => clearTimeout(timer))
})

// 确认期间风险升级时，不把用户对旧事件的同意套用到新事件。
watch(sameRisk, same => {
  if (!same && action.value === 'analyze' && confirm.value?.open) {
    confirm.value.close()
    note.value = '触发事件已变更或失效，本次分析已取消。请核对最新风险。'
  }
})

function close() {
  if (busy.value) return
  version++
  document.removeEventListener('visibilitychange', visible)
  view.value = 'closed'
  target.value = detail.value = editing.value = result.value = undefined
  confirm.value?.close()
  dialog.value?.close()
}
function visible() {
  if (!document.hidden) {
    now.value = Date.now()
    void load()
  }
}
function open(agentId = '', kind: MonitorKind = 'rule', id?: string) {
  if (!dialog.value?.open) {
    dialog.value?.showModal()
    now.value = Date.now()
    document.addEventListener('visibilitychange', visible)
  }
  resetFilters(kind, agentId)
  if (id && agentId) go(kind, id, agentId)
  else back()
}
defineExpose({ open })
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', visible)
  version++
})

function resetFilters(kind: MonitorKind, agentId: string, ruleId = '') {
  tab.value = kind
  scoped.value = !!ruleId
  Object.assign(filters, { agentId, status: '', state: '', type: '', ruleId, eventId: '' })
  page.value = 1
}
function back(message = '') {
  target.value = detail.value = editing.value = undefined
  view.value = 'list'
  note.value = message
  turn(page.value)
}
function choose(kind: MonitorKind) {
  resetFilters(kind, filters.agentId)
  back()
}
function turn(number: number) {
  page.value = number
  result.value = undefined
  void load()
}
function go(kind: MonitorKind, id: string, agentId = target.value?.agentId) {
  if (!agentId) return
  target.value = { agentId, kind, id }
  view.value = 'detail'
  detail.value = undefined
  note.value = ''
  void load()
}
function history() {
  if (!detail.value) return
  resetFilters('event', detail.value.rule.agentId, detail.value.rule.id)
  back()
}
function removed() {
  confirm.value?.close()
  if (scoped.value) resetFilters('event', '')
  back('该资源已删除或不可用，已刷新列表。')
}

// 快速筛选、跨角色跳转与重连可能产生并发读取。只有当前视图的最后一次结果可以生效。
async function load() {
  if (view.value === 'closed' || view.value === 'create') return
  const current = ++version
  error.value = ''
  loading.value = true
  try {
    if (target.value) {
      const data = await monitorDetail(target.value)
      if (current !== version) return
      now.value = Date.now()
      detail.value = data
    } else {
      const list = await monitorPage(tab.value, filters, page.value, scoped.value)
      if (current !== version) return
      now.value = Date.now()
      result.value = list
      if (page.value > pages.value) turn(pages.value)
    }
  } catch (cause) {
    if (current !== version) return
    if (cause instanceof ApiError && cause.status === 404 && (target.value || scoped.value)) removed()
    else error.value = (cause as Error).message
  } finally {
    if (current === version) loading.value = false
  }
}
watch(() => store.monitorRevision, load)
watch(agents, map => {
  if (filters.agentId && !map[filters.agentId]) {
    resetFilters(tab.value, '')
    if (view.value === 'list') turn(1)
  }
  if (target.value && !map[target.value.agentId]) removed()
})
function create() {
  version++
  loading.value = false
  error.value = note.value = ''
  editing.value = undefined
  view.value = 'create'
}
async function edit() {
  if (!target.value || busy.value) return
  const { agentId, id } = target.value
  busy.value = true
  try {
    const rule = await loadRule(agentId, id)
    if (target.value?.id !== id) return
    editing.value = rule
    detail.value = { rule }
    view.value = 'edit'
    error.value = ''
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) removed()
    else error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}
function saved(rule: MonitorRule) {
  editing.value = undefined
  go('rule', rule.id, rule.agentId)
}
function cancelForm() {
  if (view.value === 'create') back()
  else {
    view.value = 'detail'
    void load()
  }
}
function ask(type: 'delete' | 'analyze') {
  action.value = type
  pendingEventId.value = type === 'analyze' ? detail.value?.event?.id ?? '' : ''
  confirm.value?.showModal()
}
async function operate(type: 'pause' | 'enable' | 'disable' | 'delete' | 'analyze') {
  const data = detail.value
  if (!data || busy.value || (type === 'analyze' && modelIssue.value)) return
  busy.value = true
  error.value = note.value = ''
  confirm.value?.close()
  try {
    if (type === 'delete') {
      await deleteRule(data.rule)
      refreshNotifications()
      if (scoped.value) resetFilters('rule', data.rule.agentId)
      back('已删除规则并隐藏关联记录。')
    } else if (type === 'analyze') {
      if (!data.event || !sameRisk.value || !currentRisk(data, Date.now())) throw new Error('风险事件已变更或失效，请重新核对。')
      const advice = await analyze(data.event)
      go('advice', advice.id, advice.agentId)
    } else {
      detail.value = { rule: await changeRule(data.rule, type) }
      refreshMonitors()
    }
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) removed()
    else {
      note.value = (cause as Error).message
      refreshMonitors()
    }
  } finally {
    busy.value = false
  }
}
function linkedTask(id: string) {
  if (!target.value || busy.value) return
  const { agentId } = target.value
  close()
  emit('task', agentId, '', id)
}
function recordExperience(id: string) {
  if (!target.value || busy.value) return
  const { agentId } = target.value
  close()
  emit('experience', agentId, id)
}
</script>

<template>
  <dialog ref="dialog" class="monitor-center" aria-label="监控中心" @cancel.prevent="close">
    <header>
      <Activity v-if="view === 'list'" :size="19" />
      <button v-else-if="view === 'detail'" class="icon-btn" :disabled="busy" aria-label="返回列表" title="返回列表" @click="back()"><ArrowLeft :size="19" /></button>
      <h2>{{ title }}</h2>
      <button v-if="view === 'list' && tab === 'rule'" class="btn primary" @click="create"><Plus :size="15" />新建规则</button>
      <button v-if="view === 'list' || view === 'detail'" class="icon-btn" title="刷新监控" aria-label="刷新监控" :disabled="loading || busy" @click="load"><RefreshCw :size="16" /></button>
      <button class="icon-btn" aria-label="关闭监控中心" title="关闭监控中心" :disabled="busy" @click="close"><X :size="18" /></button>
    </header>
    <p v-if="error || note" class="mc-error" role="status">{{ error || note }}</p>
    <template v-if="view === 'list'">
      <nav>
        <button v-for="(label, key) in kinds" :key="key" :aria-pressed="tab === key" @click="choose(key)">{{ label }}</button>
      </nav>
      <form class="monitor-filters" @submit.prevent="turn(1)" @change="turn(1)">
        <select v-model="filters.agentId" name="agentId" aria-label="筛选智能体" class="field" @change="scoped = false">
          <option value="">全部智能体</option>
          <option v-for="agent in store.agents" :key="agent.id" :value="agent.id">{{ labels[agent.id] }}</option>
        </select>
        <template v-if="tab === 'rule'">
          <select v-model="filters.status" name="status" class="field" aria-label="运行状态">
            <option value="">全部运行状态</option>
            <option v-for="(label, key) in statuses" :key="key" :value="key">{{ label }}</option>
          </select>
          <select v-model="filters.state" name="state" class="field" aria-label="检测状态">
            <option value="">全部检测状态</option>
            <option v-for="(label, key) in states" :key="key" :value="key">{{ label }}</option>
          </select>
        </template>
        <template v-else>
          <input v-model.trim="filters.ruleId" name="ruleId" class="field" aria-label="筛选规则 ID" placeholder="规则 ID" @change="scoped = false" />
          <select v-if="tab === 'event'" v-model="filters.type" name="type" class="field" aria-label="事件类型">
            <option value="">全部事件</option>
            <option v-for="(label, key) in eventTypes" :key="key" :value="key">{{ label }}</option>
          </select>
          <template v-else>
            <input v-model.trim="filters.eventId" name="eventId" class="field" aria-label="筛选事件 ID" placeholder="事件 ID" />
            <select v-model="filters.status" name="status" class="field" aria-label="建议状态">
              <option value="">全部建议状态</option>
              <option v-for="(label, key) in adviceStatuses" :key="key" :value="key">{{ label }}</option>
            </select>
          </template>
        </template>
        <button class="btn" type="button" @click="resetFilters(tab, ''); back()">重置</button>
      </form>
      <div v-if="result?.kind === 'event'" class="mc-stats">
        <span>共 {{ result.stats.total }} 条</span><span>预警 {{ result.stats.warning }}</span>
        <span>严重 {{ result.stats.critical }}</span><span>恢复 {{ result.stats.recovered }}</span><span>断流 {{ result.stats.stale }}</span>
      </div>
      <div class="mc-scroll mc-list" :aria-busy="loading">
        <p v-if="!result?.data.items.length" class="mc-blank">{{ loading ? '正在加载…' : error ? '请刷新重试' : '暂无符合条件的记录' }}</p>
        <template v-else-if="result.kind === 'rule'">
          <button v-for="rule in result.data.items" :key="rule.id" :data-monitor-id="rule.id" @click="go('rule', rule.id, rule.agentId)">
            <span><strong>{{ rule.name }}</strong> · {{ labels[rule.agentId] }}<small>{{ rule.target }} / {{ rule.metric }} · 第 {{ rule.version }} 版</small></span>
            <span class="mc-tag">{{ statuses[ruleStatus(rule, now)] }}</span>
            <span class="mc-tag" :data-state="rule.state">{{ states[rule.state] }}</span>
            <span class="mc-value">{{ isCurrentReading(rule, now) ? rule.value + ' ' + rule.unit : '—' }}</span>
            <ChevronRight :size="15" />
          </button>
        </template>
        <template v-else-if="result.kind === 'event'">
          <button v-for="event in result.data.items" :key="event.id" :data-monitor-id="event.id" @click="go('event', event.id, event.agentId)">
            <span><strong>{{ labels[event.agentId] }} · 第 {{ event.ruleVersion }} 版</strong>
              <small>规则 {{ event.ruleId }} · {{ monitorTime(event.createdAt) }}</small>
              <small>周期 {{ event.cycleId ?? '—' }}</small>
            </span>
            <span class="mc-tag" :data-state="event.type">{{ eventTypes[event.type] }}</span>
            <span class="mc-value">{{ event.value ?? '—' }}</span><ChevronRight :size="15" />
          </button>
        </template>
        <template v-else>
          <button v-for="item in result.data.items" :key="item.id" :data-monitor-id="item.id" @click="go('advice', item.id, item.agentId)">
            <span><strong>{{ labels[item.agentId] }} · 第 {{ item.attempt }} 次分析</strong>
              <small>事件 {{ item.eventId }} · {{ monitorTime(item.createdAt) }}</small>
            </span>
            <span class="mc-tag" :data-state="item.riskLevel">{{ states[item.riskLevel] }}</span>
            <span>{{ item.status === 'VALID' ? '已生成' : adviceStatuses[item.status] }}</span><ChevronRight :size="15" />
          </button>
        </template>
      </div>
      <footer>
        <span>共 {{ result?.data.total ?? '—' }} 条</span>
        <button class="icon-btn" aria-label="上一页" :disabled="page <= 1 || loading" @click="turn(page - 1)"><ChevronLeft :size="16" /></button>
        <span>{{ page }} / {{ pages }}</span>
        <button class="icon-btn" aria-label="下一页" :disabled="page >= pages || loading" @click="turn(page + 1)"><ChevronRight :size="16" /></button>
      </footer>
    </template>
    <MonitorRuleForm v-else-if="view === 'edit' || view === 'create'"
      :rule="editing" :agent-id="editing?.agentId || filters.agentId || store.agentId" :busy="busy"
      :changed="!!editing && (editing.version !== detail?.rule.version || !!error)"
      @busy="busy = $event" @saved="saved" @cancel="cancelForm" />
    <MonitorSample v-else-if="view === 'sample' && detail" :rule="detail.rule" :now="now" :busy="busy"
      @busy="busy = $event" @refresh="refreshMonitors" @cancel="cancelForm" @event="go('event', $event)" />
    <MonitorDetailPanel v-else-if="detail && target" :detail="detail" :kind="target.kind" :now="now" :inert="busy"
      :agent-name="labels[target.agentId] ?? target.agentId" :enabled="!!owner?.enabled" :syncing="loading || !!error"
      @go="go" @change="operate" @edit="edit" @sample="view = 'sample'" @history="history"
      @remove="ask('delete')" @analyze="ask('analyze')" @task="linkedTask" @experience="recordExperience" />
    <p v-else-if="loading" class="mc-blank">正在加载…</p>
  </dialog>
  <dialog ref="confirm" class="mc-confirm" :aria-label="action === 'delete' ? '删除规则' : '手动分析'" @close="action = undefined">
    <h2>{{ action === 'delete' ? '删除监控规则？' : '分析当前风险？' }}</h2>
    <p v-if="action === 'delete'">删除「{{ detail?.rule.name }}」后，不再接收读数，相关事件、建议和通知会一并隐藏。</p>
    <p v-else>将使用所属智能体的独立会话分析事件 {{ pendingEventId }}，可能消耗套餐额度。若已有等待中、生成中或有效的建议，会复用已有记录。系统不会执行建议。</p>
    <template v-if="action === 'analyze'">
      <p v-if="modelIssue" role="alert">{{ modelIssue }}</p>
      <p v-if="targetModel">所用模型　{{ modelName(targetModel.model) }}{{ targetModel.reasoningEffort ? ' · ' + targetModel.reasoningEffort : '' }}</p>
      <ModelVerify :model="targetModel?.model" :effort="targetModel?.reasoningEffort" />
    </template>
    <footer>
      <button class="btn" autofocus @click="confirm?.close()">取消</button>
      <button v-if="action === 'delete'" class="btn danger" :disabled="busy" @click="operate('delete')">确认删除</button>
      <button v-else class="btn primary" :disabled="busy || loading || !!error || !sameRisk || !!modelIssue" @click="operate('analyze')">确认分析</button>
    </footer>
  </dialog>
</template>
