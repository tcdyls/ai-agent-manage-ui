<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink, FileText, RefreshCw, X } from 'lucide-vue-next'
import { api } from './api'
import {
  approvalLabels, approvalOutcome, approvalQuery, canDecide, operationLabels, revisionBody, revisionError, samePreview,
  type Approval, type ApprovalCounts, type ApprovalItem, type ApprovalStatus, type Revision,
} from './approvals'
import Artifact from './Artifact.vue'
import { changeDelivery, deliveryLabels } from './delivery'
import { refreshApprovals, store } from './store'
import { taskLabel, taskTime } from './tasks'
import type { Task } from './types'
import './approvals.css'

const emit = defineEmits<{ task: [agentId: string, conversationId: string, taskId: string] }>()
type Target = { agentId: string, id: string, taskId?: string }
type Decision = 'approve' | 'reject' | 'cancel'
type Page = { items: ApprovalItem[], page: number, pageSize: number, total: number }
const decisions = { approve: '确认保存', reject: '确认拒绝', cancel: '确认取消任务' }
const dialog = ref<HTMLDialogElement>()
const body = ref<HTMLElement>()
const agentFilter = ref('')
const taskFilter = ref('')
const status = ref<ApprovalStatus | ''>('PENDING')
const statuses = Object.keys(approvalLabels) as ApprovalStatus[]
const page = ref(1)
const data = shallowRef<Page>()
const counts = shallowRef<ApprovalCounts>()
const pages = computed(() => data.value ? Math.max(1, Math.ceil(data.value.total / data.value.pageSize)) : 1)
const target = shallowRef<Target>()
const item = shallowRef<Approval>()
const task = shallowRef<Task>()
const editing = ref<Revision>()
const confirm = ref<Decision>()
const error = ref('')
const feedback = ref('')
const failed = ref(false)
const loading = ref(false)
const busy = ref(false)
const latest = computed(() => task.value?.approvalId && task.value.approvalId !== item.value?.id ? task.value.approvalId : '')
const pending = computed(() => !!item.value && !!task.value && canDecide(item.value, task.value))
const validation = computed(() => item.value && editing.value ? revisionError(item.value, editing.value) : '')
let request = 0
let timer: ReturnType<typeof setTimeout>

function agentName(id: string) {
  const agent = store.agents.find(a => a.id === id)
  if (!agent) return id
  return store.agents.some(other => other.id !== id && other.name === agent.name)
    ? agent.name + ' · ' + id.slice(0, 6) : agent.name
}

function count(key: ApprovalStatus) {
  return counts.value?.[key.toLowerCase() as Lowercase<ApprovalStatus>] ?? '—'
}

function clearSelection() {
  clearTimeout(timer)
  request++
  target.value = item.value = task.value = editing.value = confirm.value = undefined
  error.value = feedback.value = ''
  failed.value = false
  if (body.value) body.value.scrollTop = 0
}

function open(agentId = '', approvalId = '', taskId = '') {
  if (busy.value) return
  clearSelection()
  page.value = 1
  data.value = counts.value = undefined
  agentFilter.value = agentId
  taskFilter.value = taskId
  status.value = taskId || approvalId ? '' : 'PENDING'
  if (!dialog.value?.open) dialog.value?.showModal()
  if (agentId && approvalId) target.value = { agentId, id: approvalId, taskId }
  load()
}
defineExpose({ open })

function show(next?: Target) {
  if (busy.value) return
  clearSelection()
  if (next) target.value = { agentId: next.agentId, id: next.id, taskId: next.taskId }
  load()
}

function goToTask(current: Approval) {
  dialog.value?.close()
  emit('task', current.agentId, current.conversationId, current.taskId)
}

function filter(value: ApprovalStatus | '', delay = 0) {
  clearTimeout(timer)
  request++
  status.value = value
  page.value = 1
  data.value = undefined
  timer = setTimeout(load, delay)
}

async function readPreview(owner: Target) {
  const options = { agentId: owner.agentId }
  const preview = await api<Approval>('/api/approvals/' + encodeURIComponent(owner.id), options)
  if (preview.id !== owner.id || preview.agentId !== owner.agentId || (owner.taskId && preview.taskId !== owner.taskId)) {
    throw new Error('审批与目标任务不一致，请重新选择。')
  }
  const current = await api<Task>('/api/tasks/' + encodeURIComponent(preview.taskId), options)
  if (current.id !== preview.taskId || current.agentId !== preview.agentId || current.conversationId !== preview.conversationId) {
    throw new Error('任务与会话不一致，请重新选择。')
  }
  return { preview, current }
}

async function load() {
  const sequence = ++request
  clearTimeout(timer)
  error.value = ''
  loading.value = true
  try {
    if (!target.value) {
      const paths = approvalQuery(agentFilter.value, taskFilter.value, status.value, page.value)
      const [list, totals] = await Promise.all([api<Page>(paths.list), api<ApprovalCounts>(paths.counts)])
      if (sequence !== request) return
      data.value = list
      counts.value = totals
      if (page.value > pages.value) {
        page.value = pages.value
        await load()
      }
      return
    }
    const { preview, current } = await readPreview(target.value)
    if (sequence !== request) return
    // 事件只触发重查所看版本，不把旧通知或未确认的弹窗跳转到其他版本。
    if (item.value && !samePreview(item.value, preview)) throw new Error('预览内容发生变化，请返回列表重新打开。')
    item.value = preview
    task.value = current
    if (!pending.value) confirm.value = undefined
    if (preview.taskStatus === 'SAVING' || current.status === 'SAVING') timer = setTimeout(load, 3000)
  } catch (cause) {
    if (sequence !== request) return
    confirm.value = undefined
    error.value = (cause as Error).message
  } finally {
    if (sequence === request) loading.value = false
  }
}

function edit(current: Approval) {
  editing.value = { fileName: current.fileName, deliveryType: current.deliveryType, content: current.content }
  feedback.value = ''
}
function format(event: Event) {
  if (!editing.value) return
  const type = (event.target as HTMLSelectElement).value as Revision['deliveryType']
  Object.assign(editing.value, changeDelivery(editing.value, type))
}

async function submit(action: Decision | 'scope') {
  const viewed = item.value
  if (!viewed || !pending.value || busy.value || loading.value || error.value) return
  if (action === 'scope' ? !editing.value || validation.value : confirm.value !== action) return
  busy.value = true
  confirm.value = undefined
  feedback.value = ''
  failed.value = false
  const { agentId, taskId, id, version } = viewed
  const path = '/api/approvals/' + encodeURIComponent(id)
  try {
    // 取消按任务而非版本生效，和审批一样在写请求前核对版本、归属和任务状态。
    const { preview, current } = await readPreview(viewed)
    if (!samePreview(viewed, preview) || !canDecide(preview, current)) {
      throw new Error('申请已变化，本次操作未提交。请重新核对当前版本。')
    }
    if (action === 'scope' && editing.value) {
      const revised = await api<Approval>(path + '/scope', {
        method: 'PUT', agentId, body: revisionBody(viewed, editing.value),
      })
      if (revised.agentId !== agentId || revised.taskId !== taskId || revised.id === id || revised.version <= version) {
        throw new Error('未能确认新版本，请返回列表核对。')
      }
      clearSelection()
      target.value = { agentId, id: revised.id, taskId }
      item.value = revised
      feedback.value = '已生成新申请，请重新核对正文和目标位置。'
    } else if (action === 'cancel') {
      await api<Task>('/api/tasks/' + encodeURIComponent(taskId) + '/interrupt', { method: 'POST', agentId })
      feedback.value = '任务已取消。'
    } else {
      // 批准、拒绝的请求体严格只允许正整数版本号。
      await api<Approval>(path + '/' + action, { method: 'POST', agentId, body: { version } })
      feedback.value = action === 'approve' ? '已批准此版本，保存结果见下方。' : '已拒绝本次保存。'
    }
  } catch (cause) {
    failed.value = true
    feedback.value = (cause as Error).message + ' 请核对当前状态，系统不会自动重发。'
  } finally {
    refreshApprovals()
    store.revision++
    if (dialog.value?.open) await load()
    busy.value = false
  }
}

watch(() => store.approvalRevision, () => {
  if (dialog.value?.open && !busy.value) load()
})
watch(() => store.agents, (agents, old) => {
  const id = target.value?.agentId || agentFilter.value
  if (id && old.some(a => a.id === id) && !agents.some(a => a.id === id)) dialog.value?.close()
})
onBeforeUnmount(clearSelection)
</script>

<template>
  <dialog ref="dialog" class="ap-dialog" aria-label="审批中心" @close="clearSelection" @cancel="busy && $event.preventDefault()">
    <header class="ap-line ap-header">
      <button v-if="target" class="icon-btn" aria-label="返回列表" :disabled="busy" @click="show()"><ArrowLeft :size="18" /></button>
      <h2>{{ target ? '文件审批' : '审批中心' }}</h2>
      <button class="icon-btn" aria-label="刷新审批" :disabled="busy || loading" @click="load"><RefreshCw :size="16" /></button>
      <button class="icon-btn" aria-label="关闭审批中心" :disabled="busy" @click="dialog?.close()"><X :size="18" /></button>
    </header>
    <div ref="body" class="ap-body" :aria-busy="loading || busy">
      <p v-if="error" role="alert" class="ap-error">{{ error }} <button class="btn" :disabled="busy || loading" @click="load">重试</button></p>
      <template v-if="!target">
        <div class="ap-filters">
          <select v-model="agentFilter" class="field" aria-label="审批助手" @change="filter(status)">
            <option value="">全部助手</option>
            <option v-for="a in store.agents" :key="a.id" :value="a.id">{{ agentName(a.id) }}</option>
          </select>
          <input v-model="taskFilter" class="field" type="search" placeholder="按任务 ID 筛选" aria-label="审批任务 ID" @input="filter(status, 250)" />
        </div>
        <div class="ap-tabs">
          <button aria-label="全部" :aria-pressed="!status" @click="filter('')">全部 <span>{{ counts?.total ?? '—' }}</span></button>
          <button v-for="key in statuses" :key="key" :aria-pressed="key === status" :aria-label="approvalLabels[key]"
            @click="filter(key)">{{ approvalLabels[key] }} <span>{{ count(key) }}</span></button>
        </div>
        <p v-if="!data && !error" role="status" class="ap-note">正在加载申请…</p>
        <template v-if="data">
          <button v-for="entry in data.items" :key="entry.id" class="ap-item" @click="show(entry)">
            <FileText :size="21" />
            <span class="ap-item-name">
              <strong>{{ entry.fileName }}</strong>
              <small>{{ agentName(entry.agentId) }} · 第 {{ entry.version }} 版 · {{ taskTime(entry.createdAt) }}</small>
            </span>
            <span class="ap-tag" :data-approval="entry.status">{{ approvalLabels[entry.status] }}</span>
            <ChevronRight :size="15" />
          </button>
          <p v-if="!data.items.length" class="ap-empty">{{ status === 'PENDING' ? '暂无待审批的文件' : '没有符合条件的审批记录' }}</p>
          <div v-if="pages > 1" class="ap-line ap-pages">
            <span>共 {{ data.total }} 个版本</span>
            <button class="icon-btn" :disabled="loading || page === 1" aria-label="上一页审批" @click="page--; load()"><ChevronLeft :size="16" /></button>
            {{ data.page }} / {{ pages }}
            <button class="icon-btn" :disabled="loading || page === pages" aria-label="下一页审批" @click="page++; load()"><ChevronRight :size="16" /></button>
          </div>
        </template>
      </template>
      <template v-else-if="item">
        <p v-if="feedback" role="status" :class="failed ? 'ap-error' : 'ap-ok'">{{ feedback }}</p>
        <div class="ap-line ap-heading">
          <h3>{{ item.fileName }}</h3>
          <span>第 {{ item.version }} 版</span>
          <span class="ap-tag" :data-approval="item.status">{{ approvalLabels[item.status] }}</span>
        </div>
        <p class="ap-note">{{ agentName(item.agentId) }} · {{ deliveryLabels[item.deliveryType] }} · {{ taskTime(item.createdAt) }}</p>
        <p class="ap-outcome" :class="{ 'ap-warning': latest || item.errorCode }">
          {{ approvalOutcome(item) }}
          <span v-if="item.errorCode && item.status === 'APPROVED'">{{ item.errorCode }}</span>
          <button v-if="latest" class="btn" :disabled="busy" @click="show({ ...target, id: latest })">查看最新版</button>
        </p>
        <div class="ap-line ap-task" v-if="task">
          <strong>{{ task.goal }}</strong>
          <button class="btn" :disabled="busy" @click="goToTask(item)">进入任务<ExternalLink :size="14" /></button>
        </div>
        <p class="ap-note">{{ taskLabel[item.taskStatus] }} · 任务 ID {{ item.taskId }}</p>
        <dl class="ap-meta">
          <dt>保存位置</dt><dd>{{ item.relativePath }}</dd>
          <dt>影响范围</dt><dd>{{ item.impact }}</dd>
          <dt>核验方式</dt><dd>{{ item.verification }}</dd>
          <dt>UTF-8</dt><dd>{{ item.sizeBytes }} 字节</dd>
          <dt>SHA-256</dt><dd><code>{{ item.sha256 }}</code></dd>
        </dl>
        <form v-if="editing && pending" class="ap-editor" @submit.prevent="submit('scope')">
          <h3>修改交付范围</h3>
          <label>交付格式
            <select class="field" :value="editing.deliveryType" aria-label="交付格式" :disabled="busy" @change="format">
              <option value="TEXT_FILE">TXT 文件</option><option value="MARKDOWN_FILE">Markdown 文件</option>
            </select>
          </label>
          <label>文件名<input v-model="editing.fileName" aria-label="文件名" class="field" maxlength="120" :disabled="busy" /></label>
          <label>交付正文<textarea v-model="editing.content" aria-label="交付正文" class="field" rows="9" maxlength="32000" :disabled="busy" /></label>
          <p class="ap-note">{{ validation || '提交后旧版失效，需要重新预览和批准，不会再次调用模型。' }}</p>
          <div class="ap-line ap-actions">
            <button type="button" class="btn" :disabled="busy" @click="editing = undefined">放弃修改</button>
            <button class="btn primary" type="submit" :disabled="!!validation || !!error || busy || loading">提交新版本</button>
          </div>
        </form>
        <template v-else>
          <h3>交付正文</h3>
          <pre class="ap-content">{{ item.content }}</pre>
          <Artifact v-if="item.status === 'APPROVED' && item.taskStatus === 'COMPLETED' && item.artifactId"
            :agent-id="item.agentId" :task-id="item.taskId" :artifact-id="item.artifactId" />
          <template v-if="pending && !error">
            <div v-if="confirm" class="ap-confirm">
              <p v-if="confirm === 'approve'">确认将已预览的第 {{ item.version }} 版保存为「{{ item.fileName }}」？</p>
              <p v-else-if="confirm === 'reject'">拒绝第 {{ item.version }} 版将关闭任务，原文会保留。</p>
              <p v-else>取消整个任务会关闭待审批申请，原文会保留。</p>
              <div class="ap-line ap-actions">
                <button class="btn" :disabled="busy" @click="confirm = undefined">返回预览</button>
                <button class="btn" :class="confirm === 'approve' ? 'primary' : 'danger'" :disabled="loading || busy"
                  @click="submit(confirm)">{{ decisions[confirm] }}</button>
              </div>
            </div>
            <div v-else class="ap-line ap-actions">
              <button class="btn" :disabled="busy || loading" @click="confirm = 'cancel'">取消任务</button>
              <button class="btn" :disabled="busy || loading" @click="edit(item)">修改范围</button>
              <button class="btn" :disabled="busy || loading" @click="confirm = 'reject'">拒绝保存</button>
              <button class="btn primary" :disabled="busy || loading" @click="confirm = 'approve'">批准保存</button>
            </div>
          </template>
        </template>
        <h3>操作记录</h3>
        <ol class="ap-log">
          <li v-for="operation in item.operations" :key="operation.id">
            <time>{{ taskTime(operation.createdAt) }}</time>
            <span>{{ operationLabels[operation.action] || operation.action }} · {{ operation.result }}</span>
            <button v-if="operation.approvalId !== item.id" :disabled="busy"
              @click="show({ ...target, id: operation.approvalId })">查看该版本</button>
          </li>
        </ol>
      </template>
      <p v-else-if="!error" class="ap-note">正在读取申请…</p>
    </div>
  </dialog>
</template>
