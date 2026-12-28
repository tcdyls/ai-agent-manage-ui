<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight, RefreshCw, X } from 'lucide-vue-next'
import { ApiError } from './api'
import { canContinue, getCheckpoint, type Checkpoint } from './checkpoints'
import {
  confirmContinuation, continuationError, continuationOptions, listContinuations, previewContinuation,
  type ContinuationDraft, type ContinuationItem, type ContinuationPage, type Scope,
} from './continuations'
import { deliveryLabels, textDelivery } from './delivery'
import DeliveryField from './DeliveryField.vue'
import { modelName, useDerivedModel } from './models'
import ModelVerify from './ModelVerify.vue'
import { refreshConversations, showError, store } from './store'
import { taskLabel, taskTime } from './tasks'
import type { Task } from './types'
import './approvals.css'
import './continuations.css'

const emit = defineEmits<{ task: [agentId: string, conversationId: string, id: string] }>()
const dialog = ref<HTMLDialogElement>()
const body = ref<HTMLElement>()
const scope = shallowRef<Scope>()
const source = shallowRef<Task>()
const agent = computed(() => store.agents.find(a => a.id === scope.value?.agentId))
const checkpoint = shallowRef<Checkpoint>()
const draft = ref<ContinuationDraft>()
const choices = computed(() => checkpoint.value ? continuationOptions(checkpoint.value) : [])
const validation = computed(() => {
  if (!source.value || !canContinue(source.value)) return '该任务当前无法续接。'
  if (!agent.value?.enabled) return '请先启用智能体。'
  if (!checkpoint.value || !draft.value) return '请先读取可用材料。'
  return continuationError(checkpoint.value, draft.value)
})
const preview = shallowRef<Awaited<ReturnType<typeof previewContinuation>>>()
const item = computed(() => preview.value?.item)
const { effective: targetModel, issue: modelIssue } = useDerivedModel(() => item.value?.agentId)
const now = ref(Date.now())
const seconds = computed(() => item.value ? Math.max(0, Math.ceil((item.value.expiresAt - now.value) / 1000)) : 0)
const list = shallowRef<ContinuationPage>()
const pages = computed(() => list.value ? Math.max(1, Math.ceil(list.value.total / list.value.pageSize)) : 1)
const focus = ref('')
const uncertain = ref(false)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
let request = 0

watch(preview, (value, _, cleanup) => {
  if (!value) return
  now.value = Date.now()
  const timer = setInterval(() => { now.value = Date.now() }, 1000)
  cleanup(() => clearInterval(timer))
})

function scrollTop() {
  if (body.value) body.value.scrollTop = 0
}
function reset() {
  request++
  scope.value = source.value = checkpoint.value = draft.value = preview.value = list.value = undefined
  error.value = notice.value = focus.value = ''
  busy.value = loading.value = uncertain.value = false
  scrollTop()
}
function create(task: Task) {
  reset()
  scope.value = { agentId: task.agentId, taskId: task.id }
  source.value = task
  draft.value = { instruction: '', include: [], delivery: textDelivery() }
  dialog.value?.showModal()
  loadMaterials()
}
function related(agentId: string, taskId: string, continuationId = '') {
  reset()
  scope.value = { agentId, taskId }
  focus.value = continuationId
  dialog.value?.showModal()
  loadRecords()
}
defineExpose({ create, related })

async function loadMaterials() {
  if (!scope.value || !source.value || !draft.value || busy.value) return
  const current = ++request
  const { agentId, taskId } = scope.value
  loading.value = true
  error.value = ''
  try {
    const cp = await getCheckpoint(agentId, taskId)
    if (current !== request) return
    if (cp.agentId !== agentId || cp.taskId !== taskId) throw new Error('进度与来源任务不一致。')
    // 后端会复核完整进度。未勾选的字段变化也可能使旧预览失效。
    if (checkpoint.value && JSON.stringify(checkpoint.value) !== JSON.stringify(cp)) {
      preview.value = undefined
      notice.value = '来源进度或文件状态已更新，请重新核对所选材料。'
      scrollTop()
    }
    checkpoint.value = cp
    draft.value.include = draft.value.include.filter(key => choices.value.some(c => c.key === key && !c.disabled))
  } catch (cause) {
    if (current !== request) return
    preview.value = checkpoint.value = undefined
    error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}

async function loadRecords(page = 1, locate = true) {
  if (!scope.value || source.value) return
  const current = ++request
  const id = locate ? focus.value : ''
  loading.value = true
  error.value = ''
  try {
    const result = await listContinuations(scope.value, page, id, () => current === request)
    if (current !== request) return
    list.value = result
    if (id && result.items.some(entry => entry.id === id)) {
      if (uncertain.value) {
        uncertain.value = false
        notice.value = '已按原编号查到续接记录。'
        refreshTasks(scope.value.agentId)
      }
      await nextTick()
      if (current === request) body.value?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
    } else if (id && !uncertain.value) {
      notice.value = '当前列表未找到指定记录，请刷新后核对。'
    } else if (!locate) scrollTop()
  } catch (cause) {
    if (current === request) error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}

function refresh() {
  if (source.value) loadMaterials()
  else if (uncertain.value || !list.value || list.value.items.some(entry => entry.id === focus.value)) loadRecords()
  else loadRecords(list.value.page, false)
}
function refreshTasks(agentId: string) {
  store.revision++
  refreshConversations(agentId).catch(showError)
}
function locate(agentId: string, conversationId: string, id: string) {
  dialog.value?.close()
  emit('task', agentId, conversationId, id)
}

async function prepare() {
  if (!source.value || !checkpoint.value || !draft.value || busy.value || loading.value || validation.value) return
  const current = ++request
  const revision = store.checkpointRevision
  busy.value = true
  error.value = notice.value = ''
  try {
    const result = await previewContinuation(source.value, checkpoint.value, draft.value)
    if (current === request) preview.value = result
  } catch (cause) {
    if (current === request) notice.value = (cause as Error).message
  } finally {
    if (current === request) {
      busy.value = false
      scrollTop()
      if (!preview.value || revision !== store.checkpointRevision) loadMaterials()
    }
  }
}
function edit() {
  preview.value = undefined
  notice.value = ''
  scrollTop()
  loadMaterials()
}

async function submit() {
  const viewed = item.value
  if (!viewed || busy.value || loading.value || validation.value || modelIssue.value || store.auth?.status !== 'READY') return
  if (!(viewed.expiresAt > Date.now())) {
    edit()
    notice.value = '续接预览已过期，请重新预览。'
    return
  }
  const current = ++request
  busy.value = true
  let record: ContinuationItem | undefined
  try {
    record = await confirmContinuation(viewed)
  } catch (cause) {
    if (current !== request) return
    if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
      busy.value = false
      edit()
      notice.value = cause.message + ' 请核对材料后重新预览。'
      return
    }
    // 响应丢失时只查记录，不重新预览或提交。保持原编号以便重连后继续核对。
    uncertain.value = true
  }
  if (current !== request) return
  busy.value = false
  source.value = preview.value = draft.value = checkpoint.value = undefined
  focus.value = viewed.continuationId
  scrollTop()
  if (record) {
    notice.value = '已在新会话创建续接任务。'
    list.value = { items: [record], total: 1, page: 1, pageSize: 20 }
    refreshTasks(record.agentId)
  }
  loadRecords()
}

watch(() => store.checkpointRevision, loadMaterials)
watch(() => store.continuationRevision, () => { if (!source.value) refresh() })
watch(agent, value => {
  if (scope.value && !value) {
    dialog.value?.close()
    reset()
  }
})
onBeforeUnmount(reset)
</script>

<template>
  <dialog ref="dialog" aria-label="任务续接" class="ap-dialog ct-dialog" @close="reset" @cancel="busy && $event.preventDefault()">
    <header class="ap-line ap-header">
      <h2>{{ preview ? '续接预览' : source ? '在新会话继续' : '续接记录' }}</h2>
      <button class="icon-btn" aria-label="刷新续接" :disabled="loading || busy" @click="refresh"><RefreshCw :size="16" /></button>
      <button class="icon-btn" aria-label="关闭续接" :disabled="busy" @click="dialog?.close()"><X :size="18" /></button>
    </header>
    <div v-if="scope" ref="body" class="ap-body" :aria-busy="loading || busy">
      <h3>{{ agent?.name }} <span v-if="source" class="ap-tag">{{ taskLabel[source.status] }}</span></h3>
      <p class="ap-note">{{ scope.agentId }} · 任务 ID {{ scope.taskId }}</p>
      <p v-if="error" role="alert" class="ap-error">{{ error }} <button class="btn" @click="refresh">重试</button></p>
      <p v-if="notice" role="status" class="ap-outcome">{{ notice }}</p>
      <p v-if="loading && !list && !checkpoint" class="ap-note">正在读取…</p>
      <template v-if="preview && item">
        <p class="ap-outcome">{{ item.impact }}</p>
        <dl class="ap-meta">
          <dt>目标交付</dt><dd>{{ deliveryLabels[item.deliveryType] }}{{ item.fileName ? ' · ' + item.fileName : '' }}</dd>
          <dt>材料大小</dt><dd>{{ item.sizeBytes }} 字节 · UTF-8</dd>
          <dt>SHA-256</dt><dd><code>{{ item.sha256 }}</code></dd>
        </dl>
        <h3>续接指令</h3>
        <pre class="ap-content">{{ item.instruction }}</pre>
        <section v-for="part in preview.parts" :key="part.key">
          <h3>{{ part.label }}</h3>
          <ol v-if="Array.isArray(part.value)" class="ap-content"><li v-for="(line, i) in part.value" :key="i">{{ line }}</li></ol>
          <pre v-else class="ap-content">{{ part.value }}</pre>
        </section>
        <p v-if="seconds" class="ap-note">预览剩余 {{ Math.floor(seconds / 60) }} 分 {{ seconds % 60 }} 秒</p>
        <p v-else class="ap-warning">预览已过期，请返回修改并重新预览。</p>
        <p v-if="validation" class="ap-warning">{{ validation }}</p>
        <p v-else-if="modelIssue || store.auth?.status !== 'READY'" class="ap-warning">{{ modelIssue || '账号就绪后才可确认续接。' }}</p>
        <ModelVerify v-if="modelIssue" :model="targetModel?.model" :effort="targetModel?.reasoningEffort" />
        <p v-if="targetModel" class="ap-note">新会话将使用 {{ modelName(targetModel.model) }}{{ targetModel.reasoningEffort ? ' · ' + targetModel.reasoningEffort : '' }}，不会继承来源项目的访问权。</p>
        <div class="ap-line ap-actions">
          <button class="btn" :disabled="busy" @click="edit">返回修改</button>
          <button class="btn primary" :disabled="busy || loading || !seconds || !!validation || !!modelIssue || store.auth?.status !== 'READY'" @click="submit">
            {{ busy ? '正在确认…' : '确认续接' }}
          </button>
        </div>
      </template>
      <form v-else-if="draft && source" @submit.prevent="prepare">
        <p class="ap-outcome">保留原任务，只将勾选的材料带入同一智能体的新会话。预览不会创建任务或调用模型。</p>
        <label>续接指令
          <textarea v-model="draft.instruction" class="field" aria-label="续接指令" placeholder="希望新任务完成什么？" maxlength="32000" rows="3" :disabled="busy" />
        </label>
        <h3>选择材料</h3>
        <p v-if="checkpoint?.checkpointTaskId && checkpoint.checkpointTaskId !== scope.taskId" class="ap-note">
          沿用先前任务的步骤 · {{ checkpoint.checkpointTaskId }}
        </p>
        <label v-for="choice in choices" :key="choice.key" class="ct-option" :class="{ unavailable: choice.disabled }">
          <input v-model="draft.include" type="checkbox" :aria-label="choice.label" :value="choice.key" :disabled="busy || choice.disabled" />
          <span><strong>{{ choice.label }}</strong>
            <small>{{ Array.isArray(choice.value) ? choice.value.join(' · ') : choice.value }}</small>
          </span>
        </label>
        <p v-if="checkpoint && !choices.length" class="ap-note">暂无可用材料，请先保存进度。</p>
        <h3>目标交付方式</h3>
        <DeliveryField v-model="draft.delivery" :disabled="busy" />
        <p v-if="validation && !loading" class="ap-warning">{{ validation }}</p>
        <div class="ap-line ap-actions">
          <button type="button" class="btn" :disabled="busy" @click="dialog?.close()">取消</button>
          <button type="submit" class="btn primary" :disabled="busy || loading || !!validation">{{ busy ? '正在预览…' : '预览续接' }}</button>
        </div>
      </form>
      <template v-else>
        <p v-if="uncertain" class="ap-outcome ap-warning">确认结果待核对。请刷新查找原续接编号 {{ focus }}，避免重复创建任务。</p>
        <template v-if="list">
          <article v-for="entry in list.items" :key="entry.id" class="ct-record" :aria-current="entry.id === focus">
            <div class="ap-line">
              <strong>{{ entry.sourceTaskId === scope.taskId ? '由本任务续接' : '续接来源' }}</strong>
              <span class="ap-tag">{{ taskLabel[entry.targetTaskStatus] }}</span>
            </div>
            <p class="ap-note">{{ taskTime(entry.confirmedAt) }} · {{ deliveryLabels[entry.deliveryType] }} {{ entry.fileName }}</p>
            <p class="ct-instruction">{{ entry.instruction }}</p>
            <details>
              <summary>续接编号 · {{ entry.id }}</summary>
              <p>来源任务 · {{ entry.sourceTaskId }}</p>
              <p>目标任务 · {{ entry.targetTaskId }}</p>
              <p v-if="entry.artifactId">来源产物 · {{ entry.artifactId }}</p>
              <p>SHA-256 · {{ entry.sha256 }}</p>
            </details>
            <div class="ap-line ap-actions">
              <button class="btn" @click="locate(entry.agentId, '', entry.sourceTaskId)">查看源任务</button>
              <button class="btn primary" @click="locate(entry.agentId, entry.targetConversationId, entry.targetTaskId)">查看目标任务</button>
            </div>
          </article>
          <p v-if="!list.total" class="ap-empty">暂无续接记录</p>
          <div v-if="pages > 1" class="ap-line ap-pages">
            <span>共 {{ list.total }} 条记录</span>
            <button class="icon-btn" aria-label="上一页续接" :disabled="loading || list.page === 1" @click="loadRecords(list.page - 1, false)"><ChevronLeft :size="16" /></button>
            {{ list.page }} / {{ pages }}
            <button class="icon-btn" aria-label="下一页续接" :disabled="loading || list.page >= pages" @click="loadRecords(list.page + 1, false)"><ChevronRight :size="16" /></button>
          </div>
        </template>
      </template>
    </div>
  </dialog>
</template>
