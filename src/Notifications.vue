<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import {
  ArrowLeft, Bell, CheckCheck, ChevronLeft, ChevronRight, CircleUserRound,
  Inbox, MailCheck, Monitor, RefreshCw, X,
} from 'lucide-vue-next'
import Avatar from './Avatar.vue'
import {
  desktopStatuses, fetchNotifications, getSettings, markAllRead, markRead, notificationTarget,
  notificationTypes, saveSettings, settingsLabels,
  type Notice, type NotificationFilters, type NotificationPage, type NotificationSettings,
  type NotificationStatistics,
} from './notifications'
import { refreshNotifications, store } from './store'
import type { ResourceLink } from './types'
import './notifications.css'

const emit = defineEmits<{
  task: [agentId: string, conversationId: string, taskId: string]
  approval: [agentId: string, approvalId: string, taskId: string]
  account: []
  resource: [link: ResourceLink]
}>()
const dialog = ref<HTMLDialogElement>()
const confirmation = ref<HTMLDialogElement>()
const list = ref<HTMLElement>()
const view = ref<'closed' | 'list' | 'settings'>('closed')
const filters = reactive<NotificationFilters>({ agentId: '', type: '', read: '' })
const tabs = [
  { label: '全部', value: '', count: 'total' },
  { label: '未读', value: 'false', count: 'unread' },
  { label: '已读', value: 'true', count: 'read' },
] as const
const page = ref(1)
const pageSize = 20
const result = shallowRef<NotificationPage>()
const stats = shallowRef<NotificationStatistics>()
const pageCount = computed(() => Math.max(1, Math.ceil((result.value?.total ?? 0) / pageSize)))
const loading = ref(false)
const busy = ref(false)
const message = ref('')
const error = ref('')
const settings = ref<NotificationSettings>()
const agents = computed(() => Object.fromEntries(store.agents.map(agent => [agent.id, agent])))
const agentLabels = computed(() => Object.fromEntries(store.agents.map(agent => {
  const duplicate = store.agents.some(other => other.id !== agent.id && other.name === agent.name)
  return [agent.id, duplicate ? agent.name + ' · ' + agent.id.slice(0, 6) : agent.name]
})))

function open() {
  if (dialog.value?.open) return
  Object.assign(filters, { agentId: '', type: '', read: '' })
  page.value = 1
  result.value = stats.value = undefined
  message.value = error.value = ''
  view.value = 'list'
  dialog.value?.showModal()
}
defineExpose({ open })

function close() {
  if (busy.value) return
  view.value = 'closed'
  dialog.value?.close()
}

let version = 0
async function load() {
  if (view.value !== 'list') return
  const current = ++version
  loading.value = true
  error.value = ''
  try {
    const next = await fetchNotifications(filters, page.value, pageSize)
    if (current !== version) return
    stats.value = next.stats
    result.value = next.result
    // 末页的最后一条未读被标记后，退到仍有记录的页码并重新查询。
    if (page.value > pageCount.value) page.value = pageCount.value
  } catch (cause) {
    if (current === version) error.value = (cause as Error).message
  } finally {
    if (current === version) loading.value = false
  }
}

watch(agents, map => {
  if (filters.agentId && !map[filters.agentId]) filters.agentId = ''
})
watch(filters, () => {
  page.value = 1
  stats.value = undefined
  message.value = ''
}, { flush: 'sync' })
watch([filters, page], () => {
  result.value = undefined
  list.value?.scrollTo(0, 0)
})
watch(view, () => {
  version++
  settings.value = undefined
  message.value = error.value = ''
  if (view.value === 'settings') void loadSettings()
})
// SSE 只作为刷新信号。已读数和列表始终以持久化记录为准。
watch([filters, page, view, () => store.notificationRevision], load)

function visit(item: Notice) {
  const target = notificationTarget(item)
  if (!target || (target.kind !== 'account' && !agents.value[target.agentId])) {
    error.value = '关联资源不可用，请刷新消息列表。'
    return
  }
  close()
  if (target.kind === 'account') emit('account')
  else if (target.kind === 'approval') emit('approval', target.agentId, target.approvalId, target.taskId)
  else if (target.kind === 'task') emit('task', target.agentId, target.conversationId, target.taskId)
  else emit('resource', target)
}

async function read(item: Notice | 'all') {
  if (busy.value) return
  busy.value = true
  message.value = error.value = ''
  try {
    if (item === 'all') {
      confirmation.value?.close()
      const { updated } = await markAllRead()
      message.value = '已将账号下的 ' + updated + ' 条消息标记为已读。'
    } else {
      await markRead(item.id)
    }
    refreshNotifications()
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}

async function loadSettings() {
  const current = ++version
  loading.value = true
  error.value = ''
  try {
    const data = await getSettings()
    if (current === version) settings.value = data
  } catch (cause) {
    if (current === version) error.value = (cause as Error).message
  } finally {
    if (current === version) loading.value = false
  }
}

async function save() {
  if (busy.value || !settings.value) return
  busy.value = true
  message.value = error.value = ''
  try {
    settings.value = await saveSettings(settings.value)
    message.value = '设置已保存，对后续桌面提醒生效。'
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" class="notifications" aria-label="消息中心" @cancel.prevent="close">
    <header>
      <template v-if="view === 'settings'">
        <button class="icon-btn" aria-label="返回消息列表" title="返回消息中心" :disabled="busy" @click="view = 'list'">
          <ArrowLeft :size="18" />
        </button>
        <h2>桌面提醒设置</h2>
      </template>
      <template v-else>
        <Inbox :size="19" />
        <h2>消息中心</h2>
        <button class="icon-btn" aria-label="刷新消息" title="刷新消息" :disabled="loading || busy" @click="load">
          <RefreshCw :size="16" />
        </button>
        <button class="icon-btn" aria-label="桌面提醒设置" title="桌面提醒设置" :disabled="busy" @click="view = 'settings'">
          <Monitor :size="17" />
        </button>
      </template>
      <button class="icon-btn" aria-label="关闭消息中心" title="关闭消息中心" :disabled="busy" @click="close">
        <X :size="19" />
      </button>
    </header>
    <p v-if="error" role="alert">
      {{ error }}
      <button v-if="view === 'settings' && !settings" class="btn" @click="loadSettings">重新加载</button>
    </p>
    <p v-if="message" role="status">{{ message }}</p>
    <template v-if="view === 'list'">
      <div class="notice-filters">
        <select v-model="filters.agentId" class="field" aria-label="筛选消息所属智能体">
          <option value="">全部智能体与账号</option>
          <option v-for="agent in store.agents" :key="agent.id" :value="agent.id">{{ agentLabels[agent.id] }}</option>
        </select>
        <select v-model="filters.type" class="field" aria-label="筛选消息类型">
          <option value="">全部类型</option>
          <option v-for="(label, type) in notificationTypes" :key="type" :value="type">{{ label }}</option>
        </select>
      </div>
      <div class="notice-tabs">
        <button v-for="tab in tabs" :key="tab.count" :aria-label="tab.label"
          :aria-pressed="filters.read === tab.value" @click="filters.read = tab.value">
          {{ tab.label }}<small>{{ stats?.[tab.count] ?? '—' }}</small>
        </button>
        <button class="notice-all" :disabled="busy || !store.unreadCount" @click="confirmation?.showModal()">
          <CheckCheck :size="16" />全部已读
        </button>
      </div>
      <ul ref="list" class="notice-list" :aria-busy="loading">
        <li v-if="!result?.items.length" class="notice-empty">
          <Bell :size="25" />{{ loading ? '正在加载…' : error ? '暂时无法显示消息' : '暂无符合条件的消息' }}
        </li>
        <li v-for="item in result?.items" :key="item.id" :data-notification-id="item.id" :class="{ unread: !item.read }">
          <button class="notice-open" :disabled="busy" @click="visit(item)">
            <Avatar v-if="item.agentId && agents[item.agentId]" :agent="agents[item.agentId]" :size="34" />
            <CircleUserRound v-else :size="28" />
            <span class="notice-copy">
              <span class="notice-meta">
                <span>{{ item.agentId ? agentLabels[item.agentId] ?? '智能体' : '账号提醒' }}</span>
                <time :datetime="new Date(item.createdAt).toISOString()">{{ new Date(item.createdAt).toLocaleString() }}</time>
              </span>
              <strong>{{ item.title }}</strong>
              <span>{{ item.content }}</span>
              <small :class="{ 'notice-warning': item.desktopStatus === 'FAILED' }">
                {{ desktopStatuses[item.desktopStatus] }} · {{ item.read ? '已读' : '未读' }}
              </small>
            </span>
            <ChevronRight :size="16" />
          </button>
          <button v-if="!item.read" class="icon-btn" aria-label="标记已读" title="标记已读"
            :disabled="busy" @click="read(item)"><MailCheck :size="17" /></button>
        </li>
      </ul>
      <footer>
        <span>共 {{ result?.total ?? '—' }} 条</span>
        <button class="icon-btn" aria-label="上一页" :disabled="page <= 1 || loading" @click="page--"><ChevronLeft :size="17" /></button>
        <span>{{ page }} / {{ pageCount }}</span>
        <button class="icon-btn" aria-label="下一页" :disabled="page >= pageCount || loading" @click="page++"><ChevronRight :size="17" /></button>
      </footer>
    </template>
    <template v-else-if="view === 'settings'">
      <div class="notice-settings">
        <p>本机账号的所有智能体共用这些设置。只影响之后的 Windows 桌面提醒，站内消息仍会保留。</p>
        <p>监控告警和策略建议还需开启对应规则的桌面提醒。收到交接时仅发送站内消息。</p>
        <p v-if="loading">正在加载…</p>
        <template v-if="settings">
          <label v-for="(label, key) in settingsLabels" :key="key">
            {{ label }}
            <input v-model="settings[key]" :name="key" type="checkbox" :disabled="busy" @change="message = ''" />
          </label>
          <small v-if="!settings.desktopEnabled">总开关关闭时不会发送桌面提醒，仍可预先选择提醒类型。</small>
        </template>
      </div>
      <footer>
        <button class="btn" :disabled="busy" @click="view = 'list'">返回消息中心</button>
        <button class="btn primary" :disabled="!settings || busy" @click="save">{{ busy ? '保存中…' : '保存设置' }}</button>
      </footer>
    </template>
  </dialog>
  <dialog ref="confirmation" class="notice-confirm" aria-label="确认全部已读">
    <h2>将整个账号的消息标为已读？</h2>
    <p>该操作覆盖所有智能体和账号提醒，包括当前筛选和页码之外的消息。待审批事项仍需单独处理。</p>
    <footer>
      <button class="btn" autofocus @click="confirmation?.close()">取消</button>
      <button class="btn primary" :disabled="busy" @click="read('all')">确认全部已读</button>
    </footer>
  </dialog>
</template>
