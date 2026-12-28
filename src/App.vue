<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { Activity, ArrowRightLeft, Bell, BookOpen, Brain, ChevronLeft, ChevronRight, ClipboardList, FileCheck2, PanelLeftOpen, PanelRightClose,
  PanelRightOpen, Pencil, Plus, RotateCw, X } from 'lucide-vue-next'
import Account from './Account.vue'
import ModelSettings from './ModelSettings.vue'
import ProjectCenter from './ProjectCenter.vue'
import ProjectCommands from './ProjectCommands.vue'
import ExecutionDetail from './ExecutionDetail.vue'
import SkillCenter from './SkillCenter.vue'
import SkillExecutionDetail from './SkillExecutionDetail.vue'
import './commands.css'
import { inProject, projectTitle } from './projects'
import ApprovalCenter from './ApprovalCenter.vue'
import Notifications from './Notifications.vue'
import MonitorCenter from './MonitorCenter.vue'
import HandoffCenter from './HandoffCenter.vue'
import ExperienceCenter from './ExperienceCenter.vue'
import ContinuationCenter from './ContinuationCenter.vue'
import DeliveryField from './DeliveryField.vue'
import { fileError, textDelivery } from './delivery'
import Sidebar from './Sidebar.vue'
import Chat from './Chat.vue'
import Board from './Board.vue'
import Memory from './Memory.vue'
import TaskDetail from './TaskDetail.vue'
import Avatar from './Avatar.vue'
import { connect, notify, refreshAuth, refreshConversations, reload, select, showError, store, taskChanged } from './store'
import { api, origin } from './api'
import type { Conversation, Task, TaskLink } from './types'

const layouts = { A: '三栏工作台', B: '任务看板', C: '专注对话' }
type Layout = keyof typeof layouts
const order = Object.keys(layouts) as Layout[]
const initial = new URL(location.href).searchParams.get('variant') as Layout
const site = location.origin
const layout = ref<Layout>(order.includes(initial) ? initial : 'A')
const media = matchMedia('(max-width: 800px)')
const narrow = matchMedia('(max-width: 1080px)')
const rail = reactive({ A: !media.matches, B: false, C: false })
const sidebar = ref<InstanceType<typeof Sidebar>>()
const account = ref<InstanceType<typeof Account>>()
const settings = ref<InstanceType<typeof ModelSettings>>()
const projects = ref<InstanceType<typeof ProjectCenter>>()
const commandThread = ref<Conversation>()
const execution = ref<{ agentId: string, executionId: string }>()
const skills = ref<InstanceType<typeof SkillCenter>>()
const skillExecution = ref<{ agentId: string, executionId: string }>()
function openSkillExecution(agentId: string, executionId: string) {
  skillExecution.value = { agentId, executionId }
}
function openSkills(agentId?: string, id?: string, version?: number) {
  if (media.matches) rail[layout.value] = false
  skills.value?.open(agentId, id, version)
}
watch(() => store.agents, agents => {
  if (skillExecution.value && !agents.some(a => a.id === skillExecution.value!.agentId)) skillExecution.value = undefined
})
function openExecution(agentId: string, executionId: string) {
  execution.value = { agentId, executionId }
}
const approvals = ref<InstanceType<typeof ApprovalCenter>>()
const notifications = ref<InstanceType<typeof Notifications>>()
const monitors = ref<InstanceType<typeof MonitorCenter>>()
const handoffs = ref<InstanceType<typeof HandoffCenter>>()
const experiences = ref<InstanceType<typeof ExperienceCenter>>()
const continuations = ref<InstanceType<typeof ContinuationCenter>>()
const inspector = ref(!narrow.matches && layout.value === 'A')
const panel = ref<'task' | 'memory'>('memory')
const target = ref('')
const taskId = computed(() => target.value || store.currentConversation?.lastTaskId || '')
const boardChoice = ref<HTMLDialogElement>()
const choice = ref('')
const sessionChoice = ref('')
const delivery = ref(textDelivery())
const available = computed(() => (store.conversations[choice.value] || [])
  .filter(c => !c.archived && inProject(c, store.projectFilter)))

function chooseLayout(value: Layout) {
  if (layout.value === value) return
  layout.value = value
  if (media.matches) rail[value] = false
  inspector.value = !narrow.matches && value === 'A'
  const url = new URL(location.href)
  url.searchParams.set('variant', value)
  window.history.replaceState(null, '', url)
}
function step(count: number) {
  chooseLayout(order[(order.indexOf(layout.value) + count + order.length) % order.length])
}
function resized() {
  if (media.matches) rail[layout.value] = false
  inspector.value = layout.value === 'A' && !narrow.matches
}
function picked() {
  if (layout.value === 'B') chooseLayout('A')
  if (media.matches) rail[layout.value] = false
  if (narrow.matches) inspector.value = false
}
function showMemory(agentId: string) {
  if (agentId !== store.agentId) select(agentId)
  picked()
  inspector.value = true
  panel.value = 'memory'
}
function openSettings(agentId?: string, conversationId?: string) {
  if (media.matches) rail[layout.value] = false
  settings.value?.open(agentId, conversationId)
}
function detail(id: string) {
  target.value = id
  inspector.value = true
  panel.value = 'task'
}
function openApprovals(agentId?: string, approvalId?: string, taskId?: string) {
  if (media.matches) rail[layout.value] = false
  approvals.value?.open(agentId, approvalId, taskId)
}
function openNotifications() {
  if (media.matches) rail[layout.value] = false
  notifications.value?.open()
}
function openCenter(kind: 'monitor' | 'handoff') {
  if (media.matches) rail[layout.value] = false
  if (kind === 'monitor') monitors.value?.open()
  else handoffs.value?.open()
}
function openExperience(agentId: string, taskId?: string) {
  if (media.matches) rail[layout.value] = false
  experiences.value?.open(agentId, taskId)
}

// 看板、消息和任务详情沿用同一条跳转路径。先看关联内容，再由用户决定是否切换会话。
function openResource(link: TaskLink) {
  if (media.matches) rail[layout.value] = false
  switch (link.kind) {
    case 'skillExecution': return openSkillExecution(link.agentId, link.id)
    case 'skill': return openSkills(link.scope === 'PRIVATE' ? link.agentId : undefined, link.id, link.version)
    case 'execution': return openExecution(link.agentId, link.id)
    case 'experience': return openExperience(link.agentId, link.id)
    case 'continue': return continuations.value?.create(link.task)
    case 'continuations': return continuations.value?.related(link.agentId, link.id, link.continuationId)
    case 'create': return handoffs.value?.create(link.task)
    case 'related': return handoffs.value?.related(link.agentId, link.id)
    case 'handoff': return handoffs.value?.open(link.agentId, link.id)
    default: return monitors.value?.open(link.agentId, link.kind, link.id)
  }
}
async function openAccount() {
  try { await refreshAuth() } catch (error) { showError(error) }
  account.value?.open()
}

async function openTask(agentId: string, conversationId: string, id: string, inspect = false) {
  try {
    // 消息中心可能指向未选中的助手。只从目标任务补齐缺失的会话归属。
    if (!conversationId) {
      const task = await api<Task>('/api/tasks/' + encodeURIComponent(id), { agentId })
      if (task.agentId !== agentId || task.id !== id) throw new Error('任务归属不一致，请刷新列表')
      conversationId = task.conversationId
    }
    const available = () => store.conversations[agentId]?.some(c => c.id === conversationId)
    if (!available()) await refreshConversations(agentId)
    if (!available()) throw new Error('所属会话暂不可用，请刷新后重试')
    select(agentId, conversationId)
    chooseLayout('A')
    if (media.matches) rail.A = false
    if (inspect) inspector.value = true
    target.value = id
    panel.value = 'task'
  } catch (error) {
    showError(error)
  }
}
function inspectTask(agentId: string, conversationId: string, id: string) {
  return openTask(agentId, conversationId, id, true)
}
function loadDelivery() {
  delivery.value = { ...(store.deliveries[choice.value + '/' + sessionChoice.value] ?? textDelivery()) }
}
function createTask(agentId?: string) {
  const agent = store.agents.find(a => a.enabled && a.id === (agentId || store.agentId)) ?? store.agents.find(a => a.enabled)
  if (!agent) return notify('请先新建或启用一个智能体', true)
  choice.value = agent.id
  sessionChoice.value = available.value.find(c => c.id === store.conversationId)?.id ?? available.value[0]?.id ?? ''
  loadDelivery()
  boardChoice.value?.showModal()
}
function composeTask() {
  boardChoice.value?.close()
  if (!sessionChoice.value) return sidebar.value?.newConversation(choice.value, delivery.value)
  store.deliveries[choice.value + '/' + sessionChoice.value] = delivery.value
  select(choice.value, sessionChoice.value)
  picked()
}

watch([() => store.agentId, () => store.conversationId], () => {
  target.value = ''
  panel.value = store.currentConversation?.lastTaskId ? 'task' : 'memory'
}, { flush: 'sync' })
watch(() => store.currentConversation?.lastTaskId, (id, old) => {
  if (id && !old && !target.value) panel.value = 'task'
})
function escape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || document.querySelector('dialog[open], :popover-open')) return
  if (rail[layout.value] && media.matches) rail[layout.value] = false
  else if (narrow.matches || layout.value === 'C') inspector.value = false
}
let disconnect: () => void
onMounted(() => {
  disconnect = connect()
  window.addEventListener('keydown', escape)
  media.addEventListener('change', resized)
  narrow.addEventListener('change', resized)
})
onBeforeUnmount(() => {
  disconnect()
  window.removeEventListener('keydown', escape)
  media.removeEventListener('change', resized)
  narrow.removeEventListener('change', resized)
})
</script>

<template>
  <div class="workspace" :class="{ focus: layout === 'C' }">
    <button v-if="rail[layout]" class="rail-shade shade" aria-label="关闭侧栏" @click="rail[layout] = false"></button>
    <aside v-show="rail[layout]" class="rail">
      <Sidebar ref="sidebar" :visible="rail[layout]" @hide="rail[layout] = false" @picked="picked" @memory="showMemory"
        @projects="projects?.open()" @settings="openSettings" @skills="openSkills" @task="inspectTask"
        @approvals="openApprovals()" @notifications="openNotifications" @center="openCenter" @experience="openExperience"/>
    </aside>
    <main class="space">
      <header class="bar">
        <button v-if="!rail[layout]" class="icon-btn" aria-label="展开侧栏" title="智能体与会话" @click="rail[layout] = true"><PanelLeftOpen :size="19"/></button>
        <div class="crumb">
          <span>{{ layout === 'B' ? '任务中心' : layout === 'C' ? '专注对话' : '工作台' }}</span>
          <template v-if="layout !== 'B' && store.currentAgent">
            <ChevronRight :size="14"/>
            <button @click="rail[layout] = !rail[layout]" :title="store.agentId">{{ store.currentAgent.name }}</button>
          </template>
        </div>
        <button class="connection" :class="{ connected: store.online }" :title="origin + ' · 点击重新同步'" @click="reload">
          <i></i><span>{{ store.online ? '实时连接' : '连接恢复中' }}</span>
        </button>
        <Account ref="account" @settings="openSettings"/>
        <button class="icon-btn" title="监控中心" aria-label="监控中心" @click="openCenter('monitor')"><Activity :size="18"/></button>
        <button class="icon-btn" title="角色交接" aria-label="角色交接" @click="openCenter('handoff')"><ArrowRightLeft :size="18"/></button>
        <button class="icon-btn counter" :title="'审批与文件 · ' + store.approvalCount + ' 待审批'" aria-label="审批与文件" @click="openApprovals()">
          <FileCheck2 :size="18"/><b v-if="store.approvalCount">{{ store.approvalCount > 99 ? '99+' : store.approvalCount }}</b>
        </button>
        <button class="icon-btn counter" :title="'消息中心 · ' + store.unreadCount + ' 未读'" aria-label="消息中心" @click="openNotifications">
          <Bell :size="18"/><b v-if="store.unreadCount">{{ store.unreadCount > 99 ? '99+' : store.unreadCount }}</b>
        </button>
        <button v-if="layout !== 'B' && store.currentAgent" class="icon-btn" :aria-label="inspector ? '收起详情' : '展开详情'"
          :title="inspector ? '收起详情' : '展开详情'" @click="inspector = !inspector">
          <PanelRightClose v-if="inspector" :size="18"/><PanelRightOpen v-else :size="18"/>
        </button>
      </header>
      <div v-if="store.connectionError" role="alert" class="server-error">
        <span>{{ store.connectionError }} · {{ origin }}</span><button class="btn" @click="reload"><RotateCw :size="14"/>重新连接</button>
      </div>
      <div v-if="store.projectError && !store.connectionError" role="alert" class="server-error">
        <span>无法核实本机项目。{{ store.projectError }}</span><button class="btn" @click="reload">重新同步</button>
      </div>
      <div v-if="store.skillError && !store.connectionError" role="alert" class="server-error">
        <span>无法核对 Skills 能力。{{ store.skillError }}</span><button class="btn" @click="reload">重新同步</button>
      </div>
      <div v-if="store.loading" class="empty">正在连接本机服务…</div>
      <div v-else-if="!store.currentAgent" class="empty">
        <h1>{{ store.connectionError ? '本机服务未连接' : '暂无智能体' }}</h1>
        <p v-if="store.connectionError">请确认后端已启动，并允许前端来源 {{ site }} 访问。</p>
        <button v-else class="btn primary" @click="sidebar?.newAgent()"><Plus :size="16"/>新增智能体</button>
      </div>
      <Board v-else-if="layout === 'B'" @open="openTask" @create="createTask" @approval="openApprovals" @resource="openResource" />
      <div v-else class="columns">
        <Chat :key="store.agentId + '/' + store.conversationId" :agent="store.currentAgent"
          @settings="openSettings" @commands="commandThread = $event" @skills="openSkills"
          :conversation="store.currentConversation" :target="target"
          @create="sidebar?.newConversation(store.agentId)" @auth="account?.open()"
          @memory="showMemory(store.agentId)" @toggle-rail="rail[layout] = !rail[layout]"
          @detail="detail" @sent="id => { target = id; panel = 'task' }"/>
        <button v-if="inspector" class="shade detail-shade" aria-label="关闭详情" @click="inspector = false"></button>
        <aside v-if="inspector" class="inspector">
          <nav>
            <button :class="{ active: panel === 'memory' }" @click="panel = 'memory'"><Brain :size="15"/>助手</button>
            <button :class="{ active: panel === 'task' }" :disabled="!taskId" @click="panel = 'task'"><ClipboardList :size="15"/>任务详情</button>
            <button class="icon-btn" aria-label="关闭详情面板" @click="inspector = false"><X :size="16"/></button>
          </nav>
          <TaskDetail v-if="panel === 'task' && taskId" :key="taskId" :task-id="taskId" :agent-id="store.agentId"
            @updated="taskChanged" @approval="openApprovals" @task="inspectTask" @resource="openResource"/>
          <template v-else>
            <div class="profile">
              <Avatar :agent="store.currentAgent" :size="41"/>
              <div><strong>{{ store.currentAgent.name }}</strong><small>{{ store.currentAgent.enabled ? '已启用' : '已停用' }} · {{ store.conversations[store.agentId]?.length ?? 0 }} 个会话</small></div>
              <button class="icon-btn" title="编辑智能体" aria-label="编辑智能体" @click="sidebar?.editAgent(store.agentId)"><Pencil :size="15"/></button>
              <p>{{ store.currentAgent.prompt }}</p>
              <button class="btn" @click="openExperience(store.agentId)"><BookOpen :size="15"/>长期经验</button>
              <button v-if="store.p7" class="btn" @click="openSkills(store.agentId)">Skills 管理</button>
              <button v-if="store.p5" class="btn" @click="openSettings(store.agentId)">模型设置</button>
            </div>
            <div class="memory-area"><Memory :key="store.agentId" :agent-id="store.agentId"/></div>
          </template>
        </aside>
      </div>
    </main>
    <nav id="dock" aria-label="布局切换">
      <button class="arr" aria-label="上一种布局" @click="step(-1)"><ChevronLeft :size="15"/></button>
      <button v-for="id in order" :key="id" :aria-pressed="layout === id" :aria-label="layouts[id]"
        :class="{ chosen: layout === id }" @click="chooseLayout(id)"><b>{{ id }}</b>{{ layouts[id] }}</button>
      <button class="arr" aria-label="下一种布局" @click="step(1)"><ChevronRight :size="15"/></button>
    </nav>
    <ApprovalCenter ref="approvals" @task="inspectTask" @execution="openExecution" @skill="openSkills" @skill-execution="openSkillExecution"/>
    <SkillCenter ref="skills" @task="inspectTask" @execution="openSkillExecution"/>
    <SkillExecutionDetail v-if="skillExecution" :key="skillExecution.agentId + '/' + skillExecution.executionId"
      v-bind="skillExecution" @close="skillExecution = undefined"/>
    <ProjectCommands v-if="commandThread" :conversation="commandThread" @close="commandThread = undefined"
      @approval="openApprovals" @execution="openExecution"/>
    <ExecutionDetail v-if="execution" :key="execution.executionId" v-bind="execution" @close="execution = undefined"/>
    <ProjectCenter v-if="store.p5" ref="projects"/>
    <ModelSettings ref="settings"/>
    <Notifications ref="notifications" @approval="openApprovals" @task="inspectTask" @account="openAccount" @resource="openResource"/>
    <MonitorCenter ref="monitors" @task="inspectTask" @experience="openExperience"/>
    <HandoffCenter ref="handoffs" @task="inspectTask"/>
    <ExperienceCenter ref="experiences" @task="inspectTask" @resource="openResource"/>
    <ContinuationCenter ref="continuations" @task="inspectTask"/>
    <dialog ref="boardChoice" class="create-task" aria-label="新建任务">
      <form @submit.prevent="composeTask">
        <h2>新建任务</h2>
        <label>智能体<select v-model="choice" class="field" @change="sessionChoice = ''; loadDelivery()">
          <option v-for="a in store.agents" :key="a.id" :value="a.id" :disabled="!a.enabled">{{ a.name }} · {{ a.id.slice(0,8) }}</option>
        </select></label>
        <label>会话<select v-model="sessionChoice" class="field" @change="loadDelivery">
          <option value="">新建会话</option>
          <option v-for="c in available" :key="c.id" :value="c.id">{{ c.title }}{{ store.p5 ? ' · ' + projectTitle(c) : '' }}</option>
        </select></label>
        <div>交付方式<DeliveryField v-model="delivery" /></div>
        <p v-if="store.p5">进入会话后可为本次任务选择模型和推理强度。更换项目请新建会话。</p>
        <p v-else>进入会话后输入任务，使用后端默认设置。</p>
        <footer><button type="button" class="btn" @click="boardChoice?.close()">取消</button>
          <button class="btn primary" :disabled="!!fileError(delivery.deliveryType, delivery.fileName)">继续</button>
        </footer>
      </form>
    </dialog>
    <div v-if="store.toast" class="toast" :class="{ error: store.toast.error }" role="status">{{ store.toast.message }}</div>
  </div>
</template>
