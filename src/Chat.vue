<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, toRef, watch } from 'vue'
import { ArrowUp, Brain, ChevronDown, ChevronRight, CircleStop, FolderOpen, Plus, RotateCw, SlidersHorizontal, Terminal } from 'lucide-vue-next'
import Avatar from './Avatar.vue'
import DeliveryField from './DeliveryField.vue'
import SkillPicker from './SkillPicker.vue'
import { skillDraft } from './skillSelection'
import ModelFields from './ModelFields.vue'
import ModelVerify from './ModelVerify.vue'
import { canReadModels, choiceBody, emptyChoice, loadCatalog, modelState, modelStatus, selection, useSettings, type ModelChoice } from './models'
import { projectIssue, projectTitle } from './projects'
import { fileError, taskBody, textDelivery } from './delivery'
import { ApiError, api } from './api'
import { notify, refreshAuth, showError, store, taskChanged } from './store'
import { activeStatus, pendingSnapshots, readOutput, trackTask } from './streams'
import { history, runningTask, threadTasks, timeline } from './thread'
import { inspectNewTask, sourceLabel, taskLabel, taskStatusText } from './tasks'
import type { Agent, Conversation, Delivery, Message, Task, TaskSummary } from './types'

const props = defineProps<{ agent: Agent, conversation?: Conversation, target: string }>()
const emit = defineEmits<{
  commands: [thread: Conversation]
  skills: [agentId: string]
  create: [], memory: [], auth: [], toggleRail: [], detail: [id: string], sent: [id: string]
  settings: [agentId?: string, conversationId?: string]
}>()
const feed = ref<HTMLDivElement>()
const messages = shallowRef<Message[]>([])
const tasks = shallowRef<TaskSummary[]>([])
const running = shallowRef<Task>()
const loading = ref(false)
const failure = ref('')
const pinned = ref(true)
const key = computed(() => props.agent.id + '/' + props.conversation?.id)
const editor = ref<HTMLTextAreaElement>()
const picker = ref<InstanceType<typeof SkillPicker>>()
const skills = skillDraft(key.value)
const uncertain = toRef(skills, 'uncertain')
const pending = toRef(skills, 'pending')
const oldSelection = computed(() => store.p7 === false && (skills.off || skills.picked.length || skills.mentioned.length))
const draft = computed({
  get: () => store.drafts[key.value] ?? '',
  set: (value: string) => { store.drafts[key.value] = value },
})
const delivery = computed({
  get: () => store.deliveries[key.value] ?? textDelivery(),
  set: (value: Delivery) => { store.deliveries[key.value] = value },
})
const invalidFile = computed(() => fileError(delivery.value.deliveryType, delivery.value.fileName))
const rows = computed(() => props.conversation ? timeline(props.conversation, messages.value, tasks.value) : [])
const summary = computed(() => new Map(tasks.value.map(t => [t.taskId, t])))
const canControl = computed(() => running.value?.status === 'RUNNING' && !!running.value.turnId)
const authorized = computed(() => store.auth?.status === 'READY')
const editable = computed(() => props.agent.enabled && !props.conversation?.archived)
const projectProblem = computed(() => props.conversation && store.p5 ? projectIssue(props.conversation) : '')
const model = useSettings(() => props.conversation ? { agentId: props.agent.id, conversationId: props.conversation.id } : undefined)
const choice = computed({
  get: () => modelState.overrides[key.value] ?? emptyChoice(),
  set: (value: ModelChoice) => { modelState.overrides[key.value] = value },
})
const effective = computed(() => model.data.value?.effective)
const selectedModel = computed(() => selection(choice.value, effective.value))
const modelProblem = computed(() => {
  if (store.p5 === false) return ''
  if (!store.p5) return '请先确认本机服务连接。'
  if (!canReadModels.value) return '请先检查账号授权。'
  if (model.loading.value || modelState.loading) return '正在读取模型设置…'
  if (modelState.error) return modelState.error
  if (model.error.value && !(model.invalid.value && choice.value.model)) return model.error.value
  const { entry, problem } = selectedModel.value
  if (!entry || problem) return problem || '请在会话设置中选择有效的模型。'
  return entry.verified ? '' : entry.displayName + ' · ' + modelStatus(entry)
})
// 追加与中断作用于已有任务，不能因下一次发送的模型未验证而失去控制。
const canSteer = computed(() => editable.value && authorized.value && draft.value.trim() && !pending.value)
const canSend = computed(() => canSteer.value && !modelProblem.value && !projectProblem.value &&
  store.p7 !== null && !oldSelection.value)
let version = 0
let pendingTarget = props.target
let timer: ReturnType<typeof setTimeout>
let destroyed = false

function scrollEnd() {
  if (feed.value) feed.value.scrollTop = feed.value.scrollHeight
}
function rememberScroll() {
  const box = feed.value
  if (box) pinned.value = box.scrollHeight - box.scrollTop - box.clientHeight < 70
}
function locate() {
  if (!pendingTarget) return false
  const row = Array.from(feed.value?.querySelectorAll<HTMLElement>('[data-task]') ?? [])
    .find(item => item.dataset.task === pendingTarget)
  if (!row) return false
  // 跨项目定位可能和 SSE 补查重叠，等目标消息挂载后再消耗这次定位。
  pendingTarget = ''
  row.scrollIntoView({ block: 'center' })
  rememberScroll()
  return true
}

async function load() {
  const conversation = props.conversation
  if (!conversation || destroyed) return
  clearTimeout(timer)
  const current = ++version
  const first = current === 1
  if (first) loading.value = true
  try {
    const [items, list] = await Promise.all([history(conversation), threadTasks(conversation)])
    if (current !== version) return
    messages.value = items
    tasks.value = list
    const active = await runningTask(list)
    if (current !== version) return
    running.value = active
    if (active) trackTask(active)
    const scope = { agentId: conversation.agentId, conversationId: conversation.id }
    // 中途进入的运行任务按结果快照同步，避免同一段文字被 SSE 和历史重复追加。
    const results = await Promise.all(pendingSnapshots(scope).map(id => readOutput(id)))
    if (current !== version) return
    failure.value = ''
    const settled = results.some(task => task && !activeStatus(task.status))
    if (settled) {
      store.revision++
    } else if (active || list.some(t => t.status === 'QUEUED' || t.status === 'SAVING')) {
      timer = setTimeout(load, active && (!active.turnId || pendingSnapshots(scope).length) ? 2300 : 8000)
    }
  } catch (error) {
    if (current !== version) return
    failure.value = error instanceof Error ? error.message : '会话加载失败'
    running.value = undefined
  } finally {
    if (current === version) {
      loading.value = false
      await nextTick()
      if (current === version && !locate() && pinned.value) scrollEnd()
    }
  }
}

onMounted(load)
onBeforeUnmount(() => { destroyed = true; version++; clearTimeout(timer) })
watch(() => store.revision, load)
watch(() => props.target, target => { pendingTarget = target; locate() }, { flush: 'post' })
watch(rows, () => { if (pinned.value) scrollEnd() }, { flush: 'post' })

function clearSkills() {
  skills.picked = []
  skills.mentioned = []
  skills.off = false
}

async function submit(action: 'send' | 'steer' | 'interrupt') {
  const c = props.conversation
  const active = running.value
  if (!c || pending.value || (uncertain.value && action !== 'interrupt') ||
      (action === 'send' && !canSend.value) || (action === 'steer' && !canSteer.value)) return
  if (action === 'send' && invalidFile.value) return notify(invalidFile.value, true)
  if (action !== 'send' && (!canControl.value || !active || active.conversationId !== c.id)) return
  const submitted = draft.value
  const draftKey = key.value
  const selected = delivery.value
  const override = choice.value
  const path = action === 'send' ? '/api/conversations/' + c.id + '/tasks' : '/api/tasks/' + active!.id + '/' + action
  pending.value = action
  try {
    // 追加和中断沿用已有快照，只有新任务才解析当前输入。预检期间切换会话则不再发送。
    const useSkills = action === 'send' && store.p7
    const resolved = useSkills ? await picker.value?.prepare() : undefined
    if (useSkills && (!resolved || destroyed || !store.p7 || submitted !== draft.value || !editable.value ||
        !authorized.value || modelProblem.value || projectProblem.value)) return
    const result = await api<Task>(path, { method: 'POST', agentId: c.agentId,
      body: action === 'send' ? { ...taskBody(submitted, selected), ...(store.p5 ? choiceBody(override) : {}),
        ...(resolved ? { skills: resolved } : {}) }
        : action === 'steer' ? { input: submitted } : undefined })
    if (useSkills && (!result?.id || result.agentId !== c.agentId || result.conversationId !== c.id)) {
      uncertain.value = true
      return notify('返回的任务与本次会话不一致，请核对后再操作。', true)
    }
    if (action !== 'interrupt' && store.drafts[draftKey] === submitted) {
      delete store.drafts[draftKey]
      if (action === 'steer') skills.mentioned = []
    }
    // 回执期间允许编辑下一条。只消费已发送任务的选择，保留新原文，由选择器重新解析点名。
    if (action === 'send') clearSkills()
    if (action === 'send' && store.deliveries[draftKey] === selected) delete store.deliveries[draftKey]
    if (action === 'send' && modelState.overrides[draftKey] === override) delete modelState.overrides[draftKey]
    taskChanged(result)
    if (action !== 'interrupt') uncertain.value = false
    if (destroyed) return
    pinned.value = true
    if (useSkills) inspectNewTask(result)
    if (action === 'send') emit('sent', result.id)
    notify(action === 'send' ? '任务已受理' : action === 'steer' ? '已追加到当前任务' : '已请求中断')
  } catch (error) {
    showError(error)
    if (error instanceof ApiError) {
      if ((!error.status || error.status >= 500) && action !== 'interrupt') uncertain.value = true
      if (error.code.startsWith('SKILL_') || error.code === 'INVALID_SKILL_SELECTION') store.skillRevision++
      else if ([401, 403, 409, 429].includes(error.status)) await refreshAuth().catch(showError)
      if (store.p5 && ['MODEL_NOT_FOUND', 'MODEL_MISMATCH', 'UNSUPPORTED_REASONING_EFFORT', 'UNVERIFIED',
        'AUTH_CHANGED', 'USAGE_LIMIT'].includes(error.code)) await loadCatalog()
    }
    if (!destroyed) await load()
  } finally {
    pending.value = ''
  }
}

function onKey(event: KeyboardEvent) {
  if (picker.value?.onKey(event)) return
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (!uncertain.value && canSend.value) void submit('send')
}
</script>

<template>
  <section class="chat" aria-label="任务对话">
    <div ref="feed" class="feed" @scroll.passive="rememberScroll">
      <div v-if="failure" class="chat-error" role="alert">{{ failure }}<button class="btn" @click="load"><RotateCw :size="14" />重试</button></div>
      <div v-if="loading" class="empty"><p>正在读取会话…</p></div>
      <div v-else-if="!rows.length && !failure" class="empty">
        <div class="hero-avatar"><Avatar :agent="agent" :size="78" /></div>
        <h1>{{ conversation?.title ?? agent.name }}</h1>
        <p v-if="!agent.enabled">该助手已停用，仍可查看历史会话。</p>
        <p v-else-if="conversation?.archived">会话已归档。恢复后可以继续对话。</p>
        <p v-else-if="conversation">向{{ agent.name }}发送第一条消息，开始独立对话。</p>
        <p v-else>{{ agent.description || '新建会话后，即可在这里和助手对话。' }}</p>
        <button v-if="!conversation && agent.enabled" class="btn primary" @click="emit('create')"><Plus :size="17"/>新建会话</button>
      </div>
      <div v-else-if="conversation && rows.length" class="read-width history">
        <div class="subject">
          <h1>{{ conversation.title }}</h1><small>{{ tasks.length }} 个任务</small>
        </div>
        <article v-for="m in rows" :key="m.id" :data-task="m.taskId" class="message" :class="{ mine: m.role === 'USER' }">
          <div v-if="m.role === 'ASSISTANT'" class="message-author">
            <Avatar :agent="agent" :size="32"/><strong>{{ agent.name }}</strong>
            <small v-if="sourceLabel(summary.get(m.taskId))">{{ sourceLabel(summary.get(m.taskId)) }}</small>
            <button v-if="summary.has(m.taskId)" :class="{ highlighted: m.taskId === target }"
              :title="'查看任务详情 · ' + m.taskId" @click="emit('detail', m.taskId)">
              {{ taskStatusText(summary.get(m.taskId)!, !!store.p7) }}<ChevronRight :size="13"/>
            </button>
          </div>
          <details v-if="m.role === 'ASSISTANT' && m.content && summary.get(m.taskId)?.sourceType === 'MONITOR'" class="analysis-output">
            <summary>模型原文 · 请在策略建议中核对有效性</summary>
            <div class="bubble">{{ m.content }}</div>
          </details>
          <div v-else-if="m.content" class="bubble">{{ m.content }}</div>
          <button v-else class="pending-row" @click="emit('detail', m.taskId)">
            {{ summary.get(m.taskId)?.status === 'RUNNING' ? '正在生成…' : '查看任务详情' }}
          </button>
          <button v-if="m.role === 'ASSISTANT' && (summary.get(m.taskId)?.fileName ||
            ((store.p7 || summary.get(m.taskId)?.projectId) && ['WAITING_APPROVAL','SAVING'].includes(summary.get(m.taskId)?.status || '')))"
            class="chat-file" @click="emit('detail', m.taskId)">
            <span>{{ summary.get(m.taskId)?.fileName || (store.p7 ? '操作申请' : '项目操作') }}</span>
            {{ summary.get(m.taskId)?.status === 'WAITING_APPROVAL' ? '查看待审批版本' : '查看详情' }}
            <ChevronRight :size="14"/>
          </button>
        </article>
      </div>
    </div>
    <div v-if="conversation" class="read-width compose-wrap">
      <button v-if="!pinned" class="to-end icon-btn" title="回到底部" @click="scrollEnd"><ChevronDown :size="17"/></button>
      <div v-if="store.p5" class="chat-project" :title="conversation.projectId || ''">
        <FolderOpen :size="14"/><span>{{ projectTitle(conversation) }}</span>
        <small>{{ conversation.projectId ? '文件变更与命令需审批' : '无项目访问权' }}</small>
        <button v-if="store.p6 && conversation.projectId" type="button" aria-label="项目命令" class="command-link"
          @click="emit('commands', conversation)"><Terminal :size="13"/>项目命令</button>
      </div>
      <div v-if="!editable" class="lock-note">{{ conversation.archived ? '会话已归档，恢复后可继续对话' : '助手已停用，仅可查看历史' }}</div>
      <template v-else>
        <div v-if="uncertain" class="hint">提交结果不确定，草稿已保留。请先在看板核对任务，避免重复发送。<button @click="uncertain = false">已核对</button></div>
        <div v-else-if="oldSelection" class="hint">当前服务不支持草稿中的技能设置。<button @click="clearSkills">清除技能设置</button></div>
        <div v-else-if="projectProblem" class="hint">{{ projectProblem }}</div>
        <div v-else-if="!authorized && !canReadModels" class="hint">可先编辑草稿，账号就绪后即可发送。<button @click="emit('auth')">查看授权</button></div>
        <div v-else-if="modelProblem || !authorized" class="hint model-hint">
          <span>{{ modelProblem || (store.auth?.status === 'USAGE_LIMIT' ? '额度恢复后请重新验证。' : '验证模型后可发送。') }}</span>
          <ModelVerify v-if="!modelState.loading" :model="selectedModel.entry?.model" :effort="selectedModel.effort" />
          <button v-if="modelState.error || model.error.value" @click="loadCatalog(true)">刷新目录</button>
        </div>
        <div v-if="running" class="running-strip">
          <button @click="emit('detail', running.id)">{{ taskLabel[running.status] }} · {{ running.goal }}</button>
          <button class="stop-task" :disabled="!canControl || !!pending" @click="submit('interrupt')"><CircleStop :size="15"/>中断</button>
        </div>
        <div class="composer">
          <SkillPicker v-if="store.p7" ref="picker" v-model="draft" :selection="skills" :editor="editor" :agent-id="agent.id"
            @manage="emit('skills', agent.id)" />
          <textarea ref="editor" v-model="draft" rows="2" maxlength="32000" aria-label="发送消息"
            :placeholder="'给' + agent.name + '发送消息…' + (store.p7 ? ' 输入 $ 点名技能' : '')" @keydown="onKey"
            @input="picker?.suggest($event)" @compositionend="picker?.suggest($event)" @click="picker?.suggest($event)"
            @keyup.left="picker?.suggest($event)" @keyup.right="picker?.suggest($event)" />
          <div class="compose-controls">
            <button class="chip agent-chip" title="查看智能体与会话" @click="emit('toggleRail')"><Avatar :agent="agent" :size="24"/><span>{{ agent.name }}</span><ChevronDown :size="14"/></button>
            <button class="chip" title="角色记忆" aria-label="角色记忆" @click="emit('memory')"><Brain :size="16"/></button>
            <DeliveryField v-model="delivery" :disabled="!!pending" />
            <div v-if="store.p5" class="model-toolbar">
              <ModelFields v-model="choice" :base="effective" compact :disabled="!!pending || !!modelState.verifying" />
              <button class="chip" title="会话模型设置" aria-label="会话模型设置" @click="emit('settings', agent.id, conversation.id)">
                <SlidersHorizontal :size="14"/>
              </button>
              <button v-if="choice.model || choice.reasoningEffort" class="chip reset-model" :disabled="!!pending"
                title="仅本次生效，点击恢复会话设置" @click="choice = emptyChoice()">仅本次 ×</button>
            </div>
            <span v-else class="runtime"></span>
            <button v-if="running" class="btn steer" :disabled="!canControl || !canSteer || uncertain"
              :title="store.p7 ? '追加沿用原任务技能，当前选择仅用于新任务' : ''" @click="submit('steer')">追加要求</button>
            <button class="send" :disabled="!canSend || !!invalidFile || uncertain" aria-label="发送消息" :title="invalidFile || (running ? '发送为新任务，进入队列' : '发送（Enter）')" @click="submit('send')"><ArrowUp :size="20"/></button>
          </div>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.model-toolbar,.chat-project { display:flex; align-items:center; gap:4px; min-width:0 }
.model-toolbar { margin-right:auto; max-width:100% }
.model-hint { flex-wrap:wrap; overflow-wrap:anywhere }
.chat-project { font-size:12px; color:var(--sub); gap:6px; margin:0 4px 7px }
.chat-project span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.chat-project small { color:var(--muted); flex:none }
.command-link { display:inline-flex; align-items:center; gap:4px; color:var(--deep); margin-left:auto; flex:none; padding:4px 6px; border-radius:6px; background:var(--tint) }
@container (max-width:400px) { .chat-project small:has(+ .command-link) { display:none } }
.model-toolbar .chip { flex:none }
.reset-model { color:var(--deep); white-space:nowrap }
@container (max-width:640px) {
  .model-toolbar { flex-basis:100%; order:-1; border-bottom:1px solid var(--line); padding-bottom:4px }
  .send { margin-left:auto }
}
</style>
