<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  Activity, Archive, ArchiveRestore, ArrowRightLeft, BookOpen, Brain, ChevronDown, Ellipsis, Inbox, PanelLeftClose,
  FolderCog, Pencil, Plus, Power, Search, SlidersHorizontal, Trash2, X, Puzzle,
} from 'lucide-vue-next'
import AgentEditor from './AgentEditor.vue'
import ModelFields from './ModelFields.vue'
import { choiceBody, emptyChoice } from './models'
import { inProject, projectTitle } from './projects'
import Avatar from './Avatar.vue'
import { api } from './api'
import { filterConversations, notify, refreshConversations, refreshProjects, select, showError, store } from './store'
import type { Agent, Conversation, Delivery } from './types'
import './sidebar.css'

const props = defineProps<{ visible: boolean }>()
const emit = defineEmits<{
  hide: [], picked: [], memory: [agentId: string], approvals: [], notifications: []
  experience: [agentId: string]
  skills: [agentId?: string]
  task: [agentId: string, conversationId: string, taskId: string]
  projects: [], settings: [agentId: string, conversationId?: string]
  center: [kind: 'monitor' | 'handoff']
}>()
const agentEditor = ref<{ mode: 'create' | 'edit' | 'delete' | 'enable' | 'disable', agentId?: string }>()
const session = ref<{ agentId: string, conversationId?: string, title: string, delivery?: Delivery }>()
const sessionDialog = ref<HTMLDialogElement>()
const titleInput = ref<HTMLInputElement>()
const sessionError = ref('')
const projectId = ref('')
const models = ref(emptyChoice())
const unavailable = computed(() => !!projectId.value && (!store.p5 || !!store.projectError ||
  !store.projects.some(p => p.id === projectId.value && p.available)))
const removedFilter = computed(() => store.projectFilter !== '*' && !!store.projectFilter &&
  !store.projects.some(p => p.id === store.projectFilter))
const busy = ref(false)
const folded = reactive(new Set<string>())
const archives = reactive(new Set<string>())
const tree = ref<HTMLElement>()
const batch = 20
const limits = reactive<Record<string, number>>({})
const showSearch = ref(false)
const keyword = ref('')
const status = ref('')
const statuses: Record<string, string> = {
  IDLE: '空闲', RUNNING: '执行中', QUEUED: '排队中', INTERRUPTING: '中断中',
  DISABLED: '已停用', WAITING_APPROVAL: '待审批', SAVING: '审批执行中',
}
const groups = computed(() => {
  const search = keyword.value.trim().toLowerCase()
  return store.agents
    .filter(agent => !showSearch.value ||
      ((!status.value || status.value === agent.status || (status.value === 'ENABLED' && agent.enabled)) &&
        [agent.name, agent.description].some(text => text.toLowerCase().includes(search))))
    .map(agent => {
      const all = (store.conversations[agent.id] ?? []).filter(c => inProject(c, store.projectFilter))
      const lists = [false, true].map(archived => {
        const key = agent.id + '/' + archived
        const items = all.filter(item => item.archived === archived)
        return { key, archived, count: items.length, items: items.slice(0, limits[key] ?? batch) }
      })
      const duplicate = store.agents.some(other => agent.id !== other.id && agent.name === other.name)
      return { agent, lists, duplicate }
    })
})

// 切回全部项目或有其他会话更新时，选中项可能跨过当前批次边界。
const selectedIndex = computed(() => {
  const selected = store.currentConversation
  if (!selected) return -1
  return store.conversations[selected.agentId].filter(c => c.archived === selected.archived && inProject(c, store.projectFilter))
    .findIndex(c => c.id === selected.id)
})
watch([() => store.agentId, () => store.conversationId, () => store.currentConversation?.archived, selectedIndex, () => store.projectFilter],
  ([id, conversationId, archived, index], [oldId, oldConversationId]) => {
    if ((oldId !== id || oldConversationId !== conversationId) && !groups.value.some(group => group.agent.id === id)) {
      showSearch.value = false
    }
    folded.delete(id)
    if (archived) archives.add(id)
    if (archived === undefined) return
    const key = id + '/' + archived
    if (index >= (limits[key] ?? batch)) limits[key] = (Math.floor(index / batch) + 1) * batch
    nextTick(revealSelected)
  }, { immediate: true })

function revealSelected() {
  if (props.visible) tree.value?.querySelector('.side-session.selected')?.scrollIntoView({ block: 'nearest' })
}
watch(() => props.visible, revealSelected, { flush: 'post' })

function pick(agentId: string, conversationId?: string) {
  if (!groups.value.some(group => group.agent.id === agentId)) showSearch.value = false
  folded.delete(agentId)
  select(agentId, conversationId)
  emit('picked')
}

function filterProject(event: Event) {
  const filter = (event.target as HTMLSelectElement).value
  filterConversations(filter).catch(showError)
}

function newAgent() {
  agentEditor.value = { mode: 'create' }
}

function editAgent(agentId: string) {
  agentEditor.value = { mode: 'edit', agentId }
}

function newConversation(agentId: string, delivery?: Delivery) {
  const agent = store.agents.find(item => item.id === agentId)
  if (!agent) return
  if (!agent.enabled) return notify('请先启用此智能体。', true)
  openSession(agentId, undefined, delivery)
}

function shortcut(event: KeyboardEvent) {
  if (event.altKey && event.code === 'KeyN' && !event.repeat && !document.querySelector('dialog[open]')) {
    event.preventDefault()
    newConversation(store.agentId)
  }
}
onMounted(() => window.addEventListener('keydown', shortcut))
onBeforeUnmount(() => window.removeEventListener('keydown', shortcut))
defineExpose({ newConversation, newAgent, editAgent })

const menu = ref<{ agent: Agent, conversation?: Conversation }>()
const popover = ref<HTMLDivElement>()

async function showMenu(event: MouseEvent, agent: Agent, conversation?: Conversation) {
  const anchor = (event.currentTarget as HTMLElement).getBoundingClientRect()
  menu.value = { agent, conversation }
  await nextTick()
  const el = popover.value!
  el.showPopover()
  const below = innerHeight - anchor.bottom - 8
  const above = anchor.top - 8
  el.style.maxHeight = Math.max(above, below) + 'px'
  el.style.left = Math.max(8, anchor.right - el.offsetWidth) + 'px'
  el.style.top = (el.offsetHeight > below && above > below ? anchor.top - el.offsetHeight - 4 : anchor.bottom + 4) + 'px'
  el.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
}

function hideMenu() {
  if (popover.value?.matches(':popover-open')) popover.value.hidePopover()
}

function moveFocus(event: KeyboardEvent) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const items = [...popover.value!.querySelectorAll<HTMLButtonElement>('button:enabled')]
  if (!items.length) return
  event.preventDefault()
  const index = items.indexOf(document.activeElement as HTMLButtonElement)
  items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
}

// 删除事件可能来自其他页面，关闭引用已移除智能体的操作。
watch(() => store.agents.map(item => item.id), ids => {
  if (menu.value && !ids.includes(menu.value.agent.id)) hideMenu()
  if (session.value && !ids.includes(session.value.agentId)) sessionDialog.value?.close()
  for (const id of folded) if (!ids.includes(id)) folded.delete(id)
  for (const id of archives) if (!ids.includes(id)) archives.delete(id)
  for (const key of Object.keys(limits)) if (!ids.includes(key.split('/')[0])) delete limits[key]
})

async function openSession(agentId: string, conversation?: Conversation, delivery?: Delivery) {
  // 筛选了具体项目时预选该项目，仍需用户在创建前核对。重命名不提交绑定或模型。
  projectId.value = !conversation && store.p5 && store.projectFilter !== '*' ? store.projectFilter : ''
  models.value = emptyChoice()
  if (!conversation && store.p5) void refreshProjects()
  session.value = { agentId, conversationId: conversation?.id, title: conversation?.title ?? '新会话', delivery }
  sessionError.value = ''
  await nextTick()
  sessionDialog.value?.showModal()
  titleInput.value?.select()
}

async function saveSession() {
  const form = session.value
  if (!form?.title.trim() || busy.value || unavailable.value) return
  const { agentId, conversationId } = form
  busy.value = true
  sessionError.value = ''
  try {
    const body = { title: form.title.trim(),
      ...(!conversationId && projectId.value ? { projectId: projectId.value } : {}),
      ...(!conversationId && store.p5 ? choiceBody(models.value) : {}),
    }
    const result = conversationId
      ? await api<Conversation>('/api/conversations/' + encodeURIComponent(conversationId) + '/title', { method: 'PUT', agentId, body })
      : await api<Conversation>('/api/agents/' + encodeURIComponent(agentId) + '/conversations', { method: 'POST', body })
    sessionDialog.value?.close()
    try {
      await refreshConversations(agentId)
      if (!conversationId) {
        if (form.delivery) store.deliveries[agentId + '/' + result.id] = form.delivery
        pick(agentId, result.id)
      }
    } catch (e) {
      notify('会话已保存，刷新失败。' + (e as Error).message, true)
    }
  } catch (e) {
    sessionError.value = (e as Error).message
  } finally {
    busy.value = false
  }
}

async function toggleArchive(item: Conversation) {
  if (busy.value) return
  busy.value = true
  try {
    const path = '/api/conversations/' + encodeURIComponent(item.id) + (item.archived ? '/unarchive' : '/archive')
    await api(path, { method: 'POST', agentId: item.agentId })
    if (!item.archived) archives.add(item.agentId)
    await refreshConversations(item.agentId)
    notify(item.archived ? '已恢复会话' : '已归档会话')
  } catch (e) {
    notify((e as Error).message, true)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <aside class="orbit-sidebar" aria-label="智能体与会话">
    <header>
      <div class="side-brand">
        <svg viewBox="0 0 40 40" width="34" height="34" aria-hidden="true">
          <rect v-for="i in 10" :key="i" x="17" y="1" width="6" height="15" rx="3" fill="currentColor"
            :transform="'rotate(' + i * 36 + ' 20 20) rotate(17 20 13)'" />
        </svg>Orbit
      </div>
      <button class="icon-btn" title="收起侧栏" aria-label="收起侧栏" @click="emit('hide')"><PanelLeftClose :size="18" /></button>
    </header>
    <div v-if="store.p5" class="side-project">
      <select class="field" aria-label="按项目筛选会话" :value="store.projectFilter" @change="filterProject">
        <option value="*">全部项目</option>
        <option value="">无项目</option>
        <option v-if="removedFilter" :value="store.projectFilter">已移除的项目</option>
        <option v-for="p in store.projects" :key="p.id" :value="p.id" :title="p.rootPath">
          {{ p.name }}{{ p.available ? '' : ' · 不可用' }}
        </option>
      </select>
      <button class="icon-btn" title="管理项目" aria-label="管理项目" @click="emit('projects')"><FolderCog :size="17" /></button>
    </div>
    <button class="side-create" :disabled="!store.currentAgent?.enabled || busy"
      :title="store.currentAgent?.enabled ? '新建会话' : '请选择已启用的智能体'" @click="newConversation(store.agentId)">
      <Plus :size="18" />新建会话<kbd>Alt N</kbd>
    </button>
    <div class="side-section">
      <span>我的智能体　{{ store.agents.length }}</span>
      <button class="icon-btn" title="筛选智能体" aria-label="筛选智能体" :aria-expanded="showSearch" @click="showSearch = !showSearch"><Search :size="15" /></button>
      <button class="side-add" aria-label="新增智能体" @click="newAgent"><Plus :size="14" />新增</button>
    </div>
    <div v-if="showSearch" class="side-search">
      <input v-model="keyword" type="search" class="field" placeholder="名称或简介" aria-label="搜索智能体" maxlength="512" />
      <select v-model="status" class="field" aria-label="智能体状态">
        <option value="">全部状态</option>
        <option value="ENABLED">已启用</option>
        <option v-for="(name, code) in statuses" :key="code" :value="code">{{ name }}</option>
      </select>
    </div>
    <div ref="tree" class="side-tree" @scroll="hideMenu">
      <p v-if="!groups.length" class="side-blank">{{ store.agents.length ? '没有符合条件的智能体' : '暂无智能体' }}</p>
      <section v-for="{ agent, lists, duplicate } in groups" :key="agent.id">
        <div class="side-agent">
          <button class="icon-btn side-fold" :aria-label="'展开或收起' + agent.name + '的会话'" :aria-expanded="!folded.has(agent.id)"
            @click="folded.has(agent.id) ? folded.delete(agent.id) : folded.add(agent.id)"><ChevronDown :size="15" /></button>
          <button class="side-actor" :aria-current="store.agentId === agent.id" :title="agent.name + ' · ' + agent.id"
            @click="pick(agent.id)">
            <Avatar :agent="agent" :size="34" />
            <span>
              <strong>{{ agent.name }}</strong>
              <small :data-status="agent.status">{{ statuses[agent.status] ?? agent.status }}{{ duplicate ? ' · ' + agent.id.slice(0, 6) : '' }}</small>
            </span>
          </button>
          <button class="icon-btn" :aria-label="'给' + agent.name + '新建会话'" title="新建会话"
            :disabled="!agent.enabled || busy" @click="newConversation(agent.id)"><Plus :size="16" /></button>
          <button class="icon-btn" :aria-label="'管理' + agent.name" title="管理智能体" @click="showMenu($event, agent)"><Ellipsis :size="17" /></button>
        </div>
        <div v-if="!folded.has(agent.id)" class="side-sessions">
          <template v-for="list in lists" :key="list.key">
            <button v-if="list.archived && list.count" class="side-more" :aria-expanded="archives.has(agent.id)"
              @click="archives.has(agent.id) ? archives.delete(agent.id) : archives.add(agent.id)">
              <ChevronDown :size="13" />已归档 {{ list.count }}
            </button>
            <button v-if="!list.archived && !list.count && agent.enabled" class="side-more" :disabled="busy"
              @click="newConversation(agent.id)"><Plus :size="14" />新建会话</button>
            <template v-if="!list.archived || archives.has(agent.id)">
              <div v-for="item in list.items" :key="item.id" class="side-session"
                :class="{ selected: agent.id === store.agentId && store.conversationId === item.id }">
                <button :title="item.projectId ? item.title + ' · ' + projectTitle(item) : item.title"
                  :aria-current="agent.id === store.agentId && store.conversationId === item.id" @click="pick(agent.id, item.id)">
                  <span>{{ item.title }}<small v-if="store.p5 && item.projectId && store.projectFilter === '*'">{{ projectTitle(item) }}</small></span>
                </button>
                <button class="icon-btn" :aria-label="'管理会话「' + item.title + '」'" title="管理会话"
                  @click="showMenu($event, agent, item)"><Ellipsis :size="16" /></button>
              </div>
              <button v-if="list.count > list.items.length" class="side-more"
                @click="limits[list.key] = list.items.length + batch">显示更多会话</button>
            </template>
          </template>
        </div>
      </section>
    </div>
    <footer>
      <button v-if="store.p7" @click="emit('skills')"><Puzzle :size="17" />Skills 中心</button>
      <button aria-label="打开监控中心" @click="emit('center', 'monitor')"><Activity :size="17" />监控中心</button>
      <button aria-label="打开角色交接" @click="emit('center', 'handoff')"><ArrowRightLeft :size="17" />角色交接</button>
      <button @click="emit('approvals')"><Archive :size="17" />审批与文件<small v-if="store.approvalCount">{{ store.approvalCount }} 待审批</small></button>
      <button @click="emit('notifications')"><Inbox :size="17" />消息与通知<small v-if="store.unreadCount">{{ store.unreadCount }} 未读</small></button>
    </footer>
    <div ref="popover" class="side-menu" popover="auto" @click="hideMenu" @keydown="moveFocus"
      @toggle="!popover?.matches(':popover-open') && (menu = undefined)">
      <template v-if="menu?.conversation">
        <button :disabled="menu.conversation.archived || busy" @click="openSession(menu.agent.id, menu.conversation)"><Pencil :size="15" />重命名</button>
        <button v-if="store.p5" @click="emit('settings', menu.agent.id, menu.conversation.id)"><SlidersHorizontal :size="15" />模型设置</button>
        <button :disabled="busy" @click="toggleArchive(menu.conversation)">
          <ArchiveRestore v-if="menu.conversation.archived" :size="15" /><Archive v-else :size="15" />
          {{ menu.conversation.archived ? '恢复会话' : '归档会话' }}
        </button>
        <button disabled><Trash2 :size="15" />删除会话<small>暂未接入</small></button>
      </template>
      <template v-else-if="menu">
        <button :disabled="!menu.agent.enabled || busy" @click="newConversation(menu.agent.id)"><Plus :size="16" />新建会话</button>
        <button @click="editAgent(menu.agent.id)"><Pencil :size="15" />编辑智能体</button>
        <button v-if="store.p5" @click="emit('settings', menu.agent.id)"><SlidersHorizontal :size="15" />模型设置</button>
        <button @click="emit('memory', menu.agent.id)"><Brain :size="16" />角色记忆</button>
        <button @click="emit('experience', menu.agent.id)"><BookOpen :size="16" />长期经验</button>
        <button v-if="store.p7" @click="emit('skills', menu.agent.id)"><Puzzle :size="16" />Skills 管理</button>
        <button @click="agentEditor = { mode: menu.agent.enabled ? 'disable' : 'enable', agentId: menu.agent.id }">
          <Power :size="15" />{{ menu.agent.enabled ? '停用' : '启用' }}智能体
        </button>
        <button class="side-delete" @click="agentEditor = { mode: 'delete', agentId: menu.agent.id }"><Trash2 :size="15" />删除智能体</button>
      </template>
    </div>
    <AgentEditor v-if="agentEditor" v-bind="agentEditor" @created="pick" @close="agentEditor = undefined"
      @task="(agentId, taskId) => { agentEditor = undefined; emit('task', agentId, '', taskId) }" />
    <Teleport to="body">
      <dialog ref="sessionDialog" class="orbit-editor" aria-labelledby="session-title" @close="session = undefined" @cancel="busy && $event.preventDefault()">
        <form v-if="session" @submit.prevent="saveSession">
          <header>
            <h2 id="session-title">{{ session.conversationId ? '重命名会话' : '新建会话' }}</h2>
            <button type="button" class="icon-btn" aria-label="关闭" :disabled="busy" @click="sessionDialog?.close()"><X :size="18" /></button>
          </header>
          <div class="editor-body">
            <p v-if="sessionError" role="alert" class="editor-alert">{{ sessionError }}</p>
            <label>会话名称
              <input ref="titleInput" v-model="session.title" class="field" maxlength="120" required autocomplete="off" />
            </label>
            <template v-if="!session.conversationId && store.p5">
              <label>绑定项目
                <select v-model="projectId" class="field" aria-label="绑定项目" :disabled="busy">
                  <option value="">无项目</option>
                  <option v-if="projectId && !store.projects.some(p => p.id === projectId)" :value="projectId" disabled>已移除的项目</option>
                  <option v-for="p in store.projects" :key="p.id" :value="p.id" :disabled="!p.available" :title="p.rootPath">
                    {{ p.name }}{{ p.available ? '' : ' · 不可用' }}
                  </option>
                </select>
              </label>
              <p v-if="unavailable" class="editor-alert">项目不可用，请检查目录或重新选择。</p>
              <small v-else-if="projectId">{{ store.projects.find(p => p.id === projectId)?.rootPath }}<br>
                绑定后不能更换。允许读取的代码可能发送给模型，写文件和执行命令需另行审批。</small>
              <ModelFields v-model="models" :agent-id="session.agentId" :disabled="busy" />
            </template>
          </div>
          <footer>
            <button type="button" class="btn" :disabled="busy" @click="sessionDialog?.close()">取消</button>
            <button type="submit" class="btn primary" :disabled="busy || unavailable || !session.title.trim()">{{ session.conversationId ? '保存' : '创建会话' }}</button>
          </footer>
        </form>
      </dialog>
    </Teleport>
  </aside>
</template>
