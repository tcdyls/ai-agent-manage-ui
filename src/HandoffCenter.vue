<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-vue-next'
import { ApiError } from './api'
import { deliveryLabels, textDelivery } from './delivery'
import DeliveryField from './DeliveryField.vue'
import { modelName, useDerivedModel } from './models'
import ModelVerify from './ModelVerify.vue'
import {
  confirmHandoff, getHandoff, handoffError, listHandoffs, materialLabels, previewHandoff,
  type HandoffDetail, type HandoffDraft, type HandoffItem, type HandoffPage, type HandoffPreview, type HandoffScope,
} from './handoffs'
import { refreshHandoffs, store } from './store'
import { taskLabel, taskTime } from './tasks'
import type { Task } from './types'
import './approvals.css'
import './handoffs.css'

const emit = defineEmits<{ task: [agentId: string, conversationId: string, taskId: string] }>()
const dialog = ref<HTMLDialogElement>()
const body = ref<HTMLElement>()
const scope = shallowRef<HandoffScope>()
const sourceFilter = ref('')
const targetFilter = ref('')
const page = ref(1)
const list = shallowRef<HandoffPage>()
const pages = computed(() => list.value ? Math.max(1, Math.ceil(list.value.total / list.value.pageSize)) : 1)
const selected = shallowRef<{ agentId: string, id: string }>()
const detail = shallowRef<HandoffDetail>()
const source = shallowRef<Task>()
const draft = ref<HandoffDraft>()
const preview = shallowRef<HandoffPreview>()
const { effective: targetModel, issue: modelIssue } = useDerivedModel(() => preview.value?.targetAgentId)
const shown = computed(() => preview.value || detail.value)
const title = computed(() => preview.value ? '交接预览' : source.value ? '发起交接' : selected.value
  ? '交接详情' : scope.value ? '任务交接记录' : '交接记录')
const targets = computed(() => store.agents.filter(a => a.enabled && a.id !== source.value?.agentId))
const validation = computed(() => source.value && draft.value ? handoffError(source.value, draft.value, store.agents) : '')
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const uncertain = ref(false)
const now = ref(Date.now())
const seconds = computed(() => preview.value ? Math.max(0, Math.ceil((preview.value.expiresAt - now.value) / 1000)) : 0)
let request = 0

// 使用后端绝对过期时间，页面切回前台后不会延长预览有效期。
watch(preview, (value, _, clean) => {
  if (!value) return
  now.value = Date.now()
  const timer = setInterval(() => { now.value = Date.now() }, 1000)
  clean(() => clearInterval(timer))
})

function agentName(id: string | null) {
  if (!id) return '已删除的智能体'
  const agent = store.agents.find(a => a.id === id)
  if (!agent) return id
  return store.agents.some(a => a.id !== id && a.name === agent.name) ? agent.name + ' · ' + id.slice(0, 6) : agent.name
}
function top() {
  if (body.value) body.value.scrollTop = 0
}
function reset() {
  request++
  source.value = draft.value = preview.value = undefined
  scope.value = list.value = selected.value = detail.value = undefined
  page.value = 1
  sourceFilter.value = targetFilter.value = error.value = ''
  loading.value = busy.value = uncertain.value = false
  top()
}
function begin() {
  reset()
  if (!dialog.value?.open) dialog.value?.showModal()
}
function open(agentId?: string, handoffId?: string) {
  begin()
  if (agentId && handoffId) selected.value = { agentId, id: handoffId }
  load()
}
function create(task: Task) {
  begin()
  source.value = task
  draft.value = { targetAgentId: '', handoffType: 'SUMMARY', instruction: '', summary: '', delivery: textDelivery() }
}
function related(agentId: string, taskId: string) {
  begin()
  scope.value = { agentId, taskId }
  load()
}
defineExpose({ open, create, related })

async function load() {
  if (source.value || !dialog.value?.open) return
  const current = ++request
  loading.value = true
  error.value = ''
  try {
    if (selected.value) {
      const result = await getHandoff(selected.value.agentId, selected.value.id)
      if (current !== request) return
      detail.value = result
      if (uncertain.value) {
        uncertain.value = false
        refreshHandoffs()
      }
    } else {
      const result = await listHandoffs(page.value, sourceFilter.value, targetFilter.value, scope.value)
      if (current !== request) return
      list.value = result
      if (page.value > pages.value) goPage(pages.value)
    }
  } catch (cause) {
    if (current !== request) return
    detail.value = list.value = undefined
    error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}
function goPage(number: number) {
  selected.value = detail.value = list.value = undefined
  uncertain.value = false
  page.value = number
  top()
  load()
}
function inspect(item: HandoffItem) {
  const agentId = scope.value?.agentId || item.sourceAgentId || item.targetAgentId
  if (!agentId) return
  selected.value = { agentId, id: item.id }
  list.value = undefined
  top()
  load()
}
function locate(agentId: string, conversationId: string, taskId: string) {
  dialog.value?.close()
  emit('task', agentId, conversationId, taskId)
}

async function prepare() {
  if (busy.value || !source.value || !draft.value || validation.value) return
  busy.value = true
  error.value = ''
  try {
    preview.value = await previewHandoff(source.value, draft.value)
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    top()
    busy.value = false
  }
}
function edit() {
  preview.value = undefined
  top()
}

async function submit() {
  const item = preview.value
  if (!item || busy.value || validation.value || modelIssue.value || store.auth?.status !== 'READY') return
  if (item.expiresAt <= Date.now()) {
    edit()
    error.value = '预览已过期，请重新预览。'
    return
  }
  busy.value = true
  try {
    detail.value = await confirmHandoff(item)
  } catch (cause) {
    if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
      edit()
      error.value = cause.message + ' 请核对后重新预览。'
      return
    }
    // 确认响应丢失时，仅用原 ID 读取记录。即使暂时查不到，也不能自动重复确认。
    uncertain.value = true
  } finally {
    busy.value = false
    top()
  }
  selected.value = { agentId: item.sourceAgentId, id: item.handoffId }
  source.value = draft.value = preview.value = undefined
  if (uncertain.value) await load()
  else refreshHandoffs()
}

watch(() => store.handoffRevision, load)
watch(() => store.agents, agents => {
  if (!dialog.value?.open || busy.value) return
  const exists = (id?: string | null) => agents.some(a => a.id === id)
  if (source.value) {
    if (!exists(source.value.agentId)) dialog.value?.close()
    return
  }
  if (scope.value && !exists(scope.value.agentId)) {
    scope.value = undefined
    if (!selected.value) return goPage(1)
  }
  if ((sourceFilter.value && !exists(sourceFilter.value)) || (targetFilter.value && !exists(targetFilter.value))) {
    if (!exists(sourceFilter.value)) sourceFilter.value = ''
    if (!exists(targetFilter.value)) targetFilter.value = ''
    if (!selected.value) return goPage(1)
  }
  // 删除交接一方后只用另一方重新读取详情，删除双方则返回可见记录。
  if (selected.value && !exists(selected.value.agentId)) {
    const other = [detail.value?.sourceAgentId, detail.value?.targetAgentId].find(exists)
    if (!other) return goPage(1)
    selected.value = { agentId: other, id: selected.value.id }
    detail.value = undefined
    load()
  }
})
onBeforeUnmount(reset)
</script>

<template>
  <dialog ref="dialog" class="ap-dialog ho-dialog" aria-label="角色交接" @close="reset" @cancel="busy && $event.preventDefault()">
    <header class="ap-line ap-header">
      <button v-if="selected" class="icon-btn" aria-label="返回交接列表" @click="goPage(page)"><ArrowLeft :size="18" /></button>
      <h2>{{ title }}</h2>
      <button v-if="!source" class="icon-btn" aria-label="刷新交接记录" :disabled="loading" @click="load"><RefreshCw :size="16" /></button>
      <button class="icon-btn" aria-label="关闭交接" :disabled="busy" @click="dialog?.close()"><X :size="18" /></button>
    </header>
    <div ref="body" class="ap-body" :aria-busy="busy || loading">
      <p v-if="uncertain" class="ap-outcome ap-warning">交接结果尚未确认，正在按原编号核对。请刷新记录，避免重复创建任务。</p>
      <p v-if="error" role="alert" class="ap-error">{{ error }} <button v-if="!source" class="btn" @click="load">重试</button></p>
      <form v-if="source && draft && !preview" class="ho-form" @submit.prevent="prepare">
        <p>来源 · <strong>{{ agentName(source.agentId) }}</strong></p>
        <p class="ap-note">任务 ID {{ source.id }}</p>
        <label>目标智能体
          <select v-model="draft.targetAgentId" class="field" aria-label="目标智能体" :disabled="busy">
            <option disabled value="">{{ targets.length ? '选择接收方' : '暂无其他已启用的智能体' }}</option>
            <option v-for="agent in targets" :key="agent.id" :value="agent.id">{{ agentName(agent.id) }}</option>
          </select>
        </label>
        <label>交接指令
          <textarea v-model="draft.instruction" class="field" aria-label="交接指令" rows="2" maxlength="32000" :disabled="busy" placeholder="希望接收方完成什么任务？" />
        </label>
        <div class="ap-tabs">
          <button type="button" :aria-pressed="draft.handoffType === 'SUMMARY'" :disabled="busy" @click="draft.handoffType = 'SUMMARY'">指定摘要</button>
          <button type="button" :aria-pressed="draft.handoffType === 'ARTIFACT'" :disabled="busy || !source.artifactId" @click="draft.handoffType = 'ARTIFACT'">已批准产物</button>
        </div>
        <label v-if="draft.handoffType === 'SUMMARY'">交接摘要
          <textarea v-model="draft.summary" class="field" aria-label="交接摘要" rows="5" maxlength="32000" :disabled="busy" placeholder="只填写允许交给接收方的内容" />
          <small>指令与摘要共 {{ draft.instruction.length + draft.summary.length }} / 32000 个字符</small>
        </label>
        <p v-else class="ap-outcome">将交接「{{ source.fileName }}」的已批准正文，预览时核验文件。</p>
        <h3>目标交付方式</h3>
        <DeliveryField v-model="draft.delivery" :disabled="busy" />
        <p class="ap-note">预览不调用模型。接收方将使用独立会话，只能收到本次指令与选定材料，不继承来源会话、记忆、文件读取权或审批授权。</p>
        <p v-if="validation" class="ap-warning">{{ validation }}</p>
        <div class="ap-line ap-actions">
          <button type="button" class="btn" :disabled="busy" @click="dialog?.close()">取消</button>
          <button type="submit" class="btn primary" :disabled="busy || !!validation">{{ busy ? '正在预览…' : '预览交接' }}</button>
        </div>
      </form>
      <template v-else-if="shown">
        <div class="ho-route">
          <strong>{{ agentName(shown.sourceAgentId) }}</strong><ArrowRight :size="17" /><strong>{{ agentName(shown.targetAgentId) }}</strong>
        </div>
        <p v-if="preview" class="ap-outcome">{{ preview.impact }}</p>
        <p v-else-if="detail" class="ap-outcome">
          {{ detail.targetTaskStatus ? '目标任务 · ' + taskLabel[detail.targetTaskStatus] : '目标任务已不可见' }}
          <span v-if="detail.deliveryType !== 'TEXT'"> · 文件需在目标任务中独立审批</span>
        </p>
        <dl class="ap-meta">
          <template v-if="detail"><dt>交接时间</dt><dd>{{ taskTime(detail.confirmedAt) }}</dd></template>
          <dt>来源任务</dt><dd>{{ shown.sourceTaskId || '已删除' }}</dd>
          <dt>材料</dt><dd>{{ materialLabels[shown.handoffType] }}{{ preview ? ' · ' + preview.sizeBytes + ' 字节' : '' }}</dd>
          <dt>SHA-256</dt><dd><code>{{ shown.sha256 }}</code></dd>
          <dt>目标交付</dt><dd>{{ deliveryLabels[shown.deliveryType] }}{{ shown.fileName ? ' · ' + shown.fileName : '' }}</dd>
        </dl>
        <h3>交接指令</h3><pre class="ap-content">{{ shown.instruction }}</pre>
        <h3>交接正文</h3><pre class="ap-content">{{ shown.content }}</pre>
        <template v-if="preview">
          <p v-if="!seconds" class="ap-warning">预览已过期，请返回修改后重新预览。</p>
          <p v-else class="ap-note">预览剩余 {{ Math.floor(seconds / 60) }} 分 {{ seconds % 60 }} 秒</p>
          <p v-if="validation" class="ap-warning">{{ validation }}</p>
          <p v-else-if="modelIssue || store.auth?.status !== 'READY'" class="ap-warning">{{ modelIssue || '请在账号就绪后确认交接。' }}</p>
          <ModelVerify v-if="modelIssue" :model="targetModel?.model" :effort="targetModel?.reasoningEffort" />
          <p v-if="targetModel" class="ap-note">目标智能体将使用 {{ modelName(targetModel.model) }}{{ targetModel.reasoningEffort ? ' · ' + targetModel.reasoningEffort : '' }}，不会继承来源项目的访问权。</p>
          <div class="ap-line ap-actions">
            <button class="btn" :disabled="busy" @click="edit">返回修改</button>
            <button class="btn primary" :disabled="busy || !seconds || !!validation || !!modelIssue || store.auth?.status !== 'READY'" @click="submit">
              {{ busy ? '正在确认…' : '确认交接' }}
            </button>
          </div>
        </template>
        <div v-else-if="detail" class="ap-line ap-actions">
          <button v-if="detail.sourceAgentId && detail.sourceTaskId" class="btn" @click="locate(detail.sourceAgentId, '', detail.sourceTaskId)">查看源任务</button>
          <button v-if="detail.targetAgentId && detail.targetTaskId && detail.targetConversationId" class="btn primary"
            @click="locate(detail.targetAgentId, detail.targetConversationId, detail.targetTaskId)">查看目标任务</button>
        </div>
      </template>
      <template v-else-if="!selected">
        <p v-if="scope" class="ap-note">{{ agentName(scope.agentId) }} · 任务 ID {{ scope.taskId }}</p>
        <div v-else class="ap-filters">
          <select v-model="sourceFilter" class="field" aria-label="筛选来源智能体" @change="goPage(1)">
            <option value="">全部来源智能体</option>
            <option v-for="a in store.agents" :key="a.id" :value="a.id">{{ agentName(a.id) }}</option>
          </select>
          <select v-model="targetFilter" class="field" aria-label="筛选目标智能体" @change="goPage(1)">
            <option value="">全部目标智能体</option>
            <option v-for="a in store.agents" :key="a.id" :value="a.id">{{ agentName(a.id) }}</option>
          </select>
        </div>
        <template v-if="list">
          <button v-for="item in list.items" :key="item.id" class="ap-item" @click="inspect(item)">
            <span class="ap-item-name">
              <strong>{{ agentName(item.sourceAgentId) }} → {{ agentName(item.targetAgentId) }}</strong>
              <small>{{ scope ? (scope.taskId === item.sourceTaskId ? '发出 · ' : '收到 · ') : '' }}{{ materialLabels[item.handoffType] }} · {{ deliveryLabels[item.deliveryType] }} · {{ taskTime(item.confirmedAt) }}</small>
            </span>
            <span class="ap-tag">{{ item.targetTaskStatus ? taskLabel[item.targetTaskStatus] : '目标已删除' }}</span>
            <ChevronRight :size="16" />
          </button>
          <p v-if="!list.items.length" class="ap-empty">暂无交接记录</p>
          <div v-if="pages > 1" class="ap-line ap-pages">
            <span>共 {{ list.total }} 条记录</span>
            <button class="icon-btn" aria-label="上一页交接" :disabled="loading || page === 1" @click="goPage(page - 1)"><ChevronLeft :size="16" /></button>
            {{ page }} / {{ pages }}
            <button class="icon-btn" aria-label="下一页交接" :disabled="loading || page === pages" @click="goPage(page + 1)"><ChevronRight :size="16" /></button>
          </div>
        </template>
      </template>
      <p v-if="loading && !list && !detail" role="status" class="ap-note">正在读取交接记录…</p>
    </div>
  </dialog>
</template>
