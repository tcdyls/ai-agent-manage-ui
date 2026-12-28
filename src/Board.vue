<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import {
  ArrowRight, ChevronLeft, ChevronRight, ExternalLink, ListFilter, Plus, RefreshCw, Search, X,
} from 'lucide-vue-next'
import Avatar from './Avatar.vue'
import TaskDetail from './TaskDetail.vue'
import { modelName } from './models'
import { projectTitle } from './projects'
import { deliveryLabels } from './delivery'
import { api } from './api'
import { store, taskChanged } from './store'
import { queueReason, sourceLabel, taskLabel, taskLanes, taskQuery, taskStatusText, taskTime, type TaskFilters, type TaskStatistics } from './tasks'
import type { TaskLink, TaskPage, TaskStatus, TaskSummary } from './types'
import './tasks.css'

const emit = defineEmits<{
  open: [agentId: string, conversationId: string, taskId: string]
  create: [agentId?: string]
  resource: [link: TaskLink]
  approval: [agentId: string, approvalId: string, taskId: string]
}>()

const emptyFilters = (): TaskFilters => ({
  agentId: '', conversationId: '', status: [], keyword: '', startDate: '', endDate: '',
})
const filters = reactive(emptyFilters())
const expanded = ref(false)
const filterCount = computed(() => filters.status.length +
  [filters.conversationId, filters.startDate, filters.endDate].filter(Boolean).length)
const invalidRange = computed(() => !!filters.endDate && filters.startDate > filters.endDate)
const agents = computed(() => Object.fromEntries(store.agents.map(a => [a.id, a])))
const labels = computed(() => Object.fromEntries(store.agents.map(a => {
  const duplicate = store.agents.some(other => other.id !== a.id && other.name === a.name)
  return [a.id, duplicate ? a.name + ' · ' + a.id.slice(0, 6) : a.name]
})))
const conversations = computed(() =>
  store.agents.filter(a => !filters.agentId || filters.agentId === a.id)
    .flatMap(a => (store.conversations[a.id] || []).map(c => ({
      id: c.id, label: (filters.agentId ? '' : labels.value[a.id] + ' · ') + c.title + (c.projectId ? ' · ' + projectTitle(c) : '') + (c.archived ? '（已归档）' : ''),
    }))))
const statuses = Object.keys(taskLabel) as TaskStatus[]
const page = ref(1)
const pageSize = 20
const result = shallowRef<TaskPage>()
const stats = shallowRef<TaskStatistics>()
const pageCount = computed(() => Math.max(1, Math.ceil((result.value?.total ?? 0) / pageSize)))
const loading = ref(false)
const error = ref('')
const drawer = ref<HTMLDialogElement>()
const selected = shallowRef<TaskSummary>()

const lanes = computed(() => stats.value && result.value ? taskLanes(result.value.items, stats.value) : [])

let request = 0
let debounce: ReturnType<typeof setTimeout>
async function load() {
  clearTimeout(debounce)
  const current = ++request
  error.value = ''
  loading.value = !invalidRange.value
  if (invalidRange.value) return
  const query = taskQuery(filters)
  const listQuery = new URLSearchParams(query)
  listQuery.set('page', String(page.value))
  listQuery.set('pageSize', String(pageSize))
  try {
    const [data, totals] = await Promise.all([
      api<TaskPage>('/api/tasks?' + listQuery),
      api<TaskStatistics>('/api/tasks/statistics' + (query.size ? '?' + query : '')),
    ])
    if (current !== request) return
    result.value = data
    stats.value = totals
    if (page.value > pageCount.value) page.value = pageCount.value
  } catch (cause) {
    if (current === request) error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}

watch(filters, () => {
  // 筛选条件变化立即使前一次响应失效，避免快速输入时列表与筛选条件错位。
  request++
  result.value = undefined
  stats.value = undefined
  clearTimeout(debounce)
  page.value = 1
  loading.value = true
  debounce = setTimeout(load, 200)
})
watch(page, load)
watch(() => store.revision, load, { immediate: true })
watch(agents, map => {
  if (filters.agentId && !map[filters.agentId]) chooseAgent('')
  if (selected.value && !map[selected.value.agentId]) drawer.value?.close()
})
onBeforeUnmount(() => {
  clearTimeout(debounce)
  request++
})

function chooseAgent(id: string) {
  filters.agentId = id
  filters.conversationId = ''
}

function showDetail(item: TaskSummary) {
  selected.value = item
  drawer.value?.showModal()
}

function openConversation(item: TaskSummary) {
  openTask(item.agentId, item.conversationId, item.taskId)
}
function openTask(agentId: string, conversationId: string, taskId: string) {
  drawer.value?.close()
  emit('open', agentId, conversationId, taskId)
}
function openApproval(agentId: string, approvalId: string, taskId: string) {
  drawer.value?.close()
  emit('approval', agentId, approvalId, taskId)
}
function openResource(link: TaskLink) {
  drawer.value?.close()
  emit('resource', link)
}
</script>

<template>
  <div class="tb-scroll">
    <div class="tb-body">
      <header class="tb-tools">
        <h1>任务看板</h1>
        <button class="icon-btn" title="刷新看板" aria-label="刷新看板" :disabled="loading || invalidRange" @click="load">
          <RefreshCw :size="16" />
        </button>
        <button class="btn primary" @click="emit('create', filters.agentId || undefined)"><Plus :size="17" />新建任务</button>
      </header>
      <div class="tb-agents" aria-label="按助手筛选">
        <button :aria-pressed="!filters.agentId" @click="chooseAgent('')">全部助手</button>
        <button v-for="a in store.agents" :key="a.id" :title="a.name + ' · ' + a.id"
          :aria-pressed="filters.agentId === a.id" @click="chooseAgent(a.id)">
          <Avatar :agent="a" :size="23" /><span class="tk-clip">{{ labels[a.id] }}</span>
        </button>
      </div>
      <div class="tb-tools tb-search">
        <label class="tb-keyword">
          <Search :size="16" />
          <input v-model="filters.keyword" type="search" placeholder="搜索任务目标" aria-label="搜索任务目标" />
        </label>
        <button class="btn" :aria-expanded="expanded" @click="expanded = !expanded">
          <ListFilter :size="16" />筛选{{ filterCount ? ' · ' + filterCount : '' }}
        </button>
        <button v-if="filters.keyword || filters.agentId || filterCount" class="tb-clear"
          @click="Object.assign(filters, emptyFilters())">重置</button>
      </div>
      <div v-if="expanded" class="tb-options">
        <div class="tb-fields">
          <label>所属会话
            <select v-model="filters.conversationId">
              <option value="">全部会话</option>
              <option v-for="c in conversations" :key="c.id" :value="c.id">{{ c.label }}</option>
            </select>
          </label>
          <label>创建于<input v-model="filters.startDate" type="date" aria-label="开始日期" /></label>
          <label>截至<input v-model="filters.endDate" type="date" aria-label="结束日期" /></label>
        </div>
        <div class="tb-statuses" aria-label="按状态筛选，可多选">
          <label v-for="status in statuses" :key="status">
            <input v-model="filters.status" type="checkbox" :value="status" />{{ store.p5 && status === 'SAVING' ? '保存或执行中' : taskLabel[status] }}
          </label>
        </div>
      </div>
      <p v-if="invalidRange" class="tk-error" role="alert">开始日期不能晚于结束日期。</p>
      <p v-else-if="error" class="tk-error" role="alert">{{ error }} <button class="btn" @click="load">重试</button></p>
      <template v-else-if="result && stats">
        <div class="tb-pagination">
          <span>共 {{ stats.total }} 条任务</span>
          <template v-if="pageCount > 1">
            <span>本页 {{ result.items.length }} 条</span>
            <button class="icon-btn" :disabled="loading || page <= 1" aria-label="上一页" @click="page--"><ChevronLeft :size="16" /></button>
            {{ result.page }} / {{ pageCount }}
            <button class="icon-btn" :disabled="loading || page >= pageCount" aria-label="下一页" @click="page++"><ChevronRight :size="16" /></button>
          </template>
        </div>
        <div class="tb-lanes" :aria-busy="loading">
          <section v-for="lane in lanes" :key="lane.title">
            <h2><i :style="{ background: lane.color }"></i>{{ lane.title }}<span>{{ lane.count }}</span></h2>
            <button v-for="item in lane.items" :key="item.taskId" class="tb-tile" @click="showDetail(item)">
              <span class="tb-owner">
                <Avatar v-if="agents[item.agentId]" :agent="agents[item.agentId]" :size="28" />
                <span class="tk-clip" :title="item.agentId">{{ labels[item.agentId] || item.agentName }}</span>
                <time :title="taskTime(item.createdAt)">{{ taskTime(item.createdAt).slice(5) }}</time>
              </span>
              <span>
                <strong class="tb-title">{{ item.goal }}</strong>
                <span class="tb-sub"><b v-if="sourceLabel(item)" class="tb-origin">{{ sourceLabel(item) }}</b>{{ item.conversationTitle }}</span>
                <span v-if="store.p5" class="tb-summary">{{ item.projectName || (item.projectId ? '原项目' : '无项目') }} · {{ item.model ? modelName(item.model) : '模型未记录' }} · {{ item.reasoningEffort || (item.model ? '强度未指定' : '强度未记录') }}</span>
                <span v-if="item.fileName" class="tb-summary">{{ deliveryLabels[item.deliveryType || 'TEXT'] }} · {{ item.fileName }}</span>
                <span v-if="item.progress" class="tb-summary">{{ item.progress }}</span>
                <span v-if="item.status === 'QUEUED'" class="tb-summary">
                  {{ queueReason[item.queueReason || ''] || '等待调度' }}
                </span>
              </span>
              <span class="tb-footer" :data-task-status="item.status">
                {{ taskStatusText(item, !!store.p7) }}{{ item.agentQueuePosition ? ' · 第 ' + item.agentQueuePosition + ' 位' : '' }}
                <ArrowRight :size="16" />
              </span>
            </button>
            <div v-if="!lane.items.length" class="tb-empty">{{ lane.count ? '本页暂无此类任务' : '暂无任务' }}</div>
          </section>
        </div>
      </template>
      <p v-else class="tk-tip" role="status">正在加载任务…</p>
    </div>
    <dialog ref="drawer" class="tb-drawer" aria-label="任务详情" @close="selected = undefined" @click.self="drawer?.close()">
      <div v-if="selected" class="tb-drawer-content">
        <div class="tb-tools">
          <button class="btn" @click="openConversation(selected)"><ExternalLink :size="15" />进入会话</button>
          <button class="icon-btn" aria-label="关闭详情" @click="drawer?.close()"><X :size="18" /></button>
        </div>
        <!-- 原生模态框位于页面提示的上层，操作回执在框内也需可见。 -->
        <p v-if="store.toast" class="tb-feedback" :class="{ 'tk-error': store.toast.error }" role="status">{{ store.toast.message }}</p>
        <TaskDetail :agent-id="selected.agentId" :task-id="selected.taskId" standalone @updated="taskChanged"
          @approval="openApproval" @task="openTask" @resource="openResource" />
      </div>
    </dialog>
  </div>
</template>
