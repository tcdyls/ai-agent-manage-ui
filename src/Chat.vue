<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowUp, Brain, ChevronDown, ChevronRight, CircleStop, Cpu, Gauge, LockKeyhole, Plus, RotateCw } from 'lucide-vue-next'
import Avatar from './Avatar.vue'
import DeliveryField from './DeliveryField.vue'
import { fileError, taskBody, textDelivery } from './delivery'
import { ApiError, api } from './api'
import { notify, refreshAuth, showError, store, taskChanged } from './store'
import { activeStatus, pendingSnapshots, readOutput, trackTask } from './streams'
import { history, runningTask, threadTasks, timeline } from './thread'
import { sourceLabel, taskLabel } from './tasks'
import type { Agent, Conversation, Delivery, Message, Task, TaskSummary } from './types'

const props = defineProps<{ agent: Agent, conversation?: Conversation, target: string }>()
const emit = defineEmits<{
  create: [], memory: [], auth: [], toggleRail: [], detail: [id: string], sent: [id: string]
}>()
const feed = ref<HTMLDivElement>()
const messages = shallowRef<Message[]>([])
const tasks = shallowRef<TaskSummary[]>([])
const running = shallowRef<Task>()
const loading = ref(false)
const failure = ref('')
const pinned = ref(true)
const uncertain = ref(false)
const pending = ref('')
const key = computed(() => props.agent.id + '/' + props.conversation?.id)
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
const canSend = computed(() => editable.value && authorized.value && draft.value.trim() && !pending.value)
let version = 0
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
  const row = Array.from(feed.value?.querySelectorAll<HTMLElement>('[data-task]') ?? [])
    .find(item => item.dataset.task === props.target)
  row?.scrollIntoView({ block: 'center' })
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
      if (first && props.target) locate()
      else if (pinned.value) scrollEnd()
    }
  }
}

onMounted(load)
onBeforeUnmount(() => { destroyed = true; version++; clearTimeout(timer) })
watch(() => store.revision, load)
watch(() => props.target, locate, { flush: 'post' })
watch(rows, () => { if (pinned.value) scrollEnd() }, { flush: 'post' })

async function submit(action: 'send' | 'steer' | 'interrupt') {
  const c = props.conversation
  const active = running.value
  if (!c || pending.value || (action !== 'interrupt' && !canSend.value)) return
  if (action === 'send' && invalidFile.value) return notify(invalidFile.value, true)
  if (action !== 'send' && (!canControl.value || !active || active.conversationId !== c.id)) return
  const submitted = draft.value
  const draftKey = key.value
  const selected = delivery.value
  const path = action === 'send' ? '/api/conversations/' + c.id + '/tasks' : '/api/tasks/' + active!.id + '/' + action
  pending.value = action
  try {
    const result = await api<Task>(path, { method: 'POST', agentId: c.agentId,
      body: action === 'send' ? taskBody(submitted, selected) : action === 'steer' ? { input: submitted } : undefined })
    if (action !== 'interrupt' && store.drafts[draftKey] === submitted) delete store.drafts[draftKey]
    if (action === 'send' && store.deliveries[draftKey] === selected) delete store.deliveries[draftKey]
    taskChanged(result)
    if (destroyed) return
    uncertain.value = false
    pinned.value = true
    if (action === 'send') emit('sent', result.id)
    notify(action === 'send' ? '任务已受理' : action === 'steer' ? '已追加到当前任务' : '已请求中断')
  } catch (error) {
    showError(error)
    if (error instanceof ApiError) {
      if (!error.status && action !== 'interrupt') uncertain.value = true
      if ([401, 403, 409, 429].includes(error.status)) refreshAuth().catch(showError)
    }
    if (!destroyed) await load()
  } finally {
    pending.value = ''
  }
}

function onKey(event: KeyboardEvent) {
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
              {{ taskLabel[summary.get(m.taskId)!.status] }}<ChevronRight :size="13"/>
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
          <button v-if="m.role === 'ASSISTANT' && summary.get(m.taskId)?.fileName"
            class="chat-file" @click="emit('detail', m.taskId)">
            <span>{{ summary.get(m.taskId)?.fileName }}</span>
            {{ summary.get(m.taskId)?.status === 'WAITING_APPROVAL' ? '查看待审批版本' : '交付详情' }}
            <ChevronRight :size="14"/>
          </button>
        </article>
      </div>
    </div>
    <div v-if="conversation" class="read-width compose-wrap">
      <button v-if="!pinned" class="to-end icon-btn" title="回到底部" @click="scrollEnd"><ChevronDown :size="17"/></button>
      <div v-if="!editable" class="lock-note">{{ conversation.archived ? '会话已归档，恢复后可继续对话' : '助手已停用，仅可查看历史' }}</div>
      <template v-else>
        <div v-if="uncertain" class="hint">提交结果不确定，草稿已保留。请先在看板核对任务，避免重复发送。<button @click="uncertain = false">已核对</button></div>
        <div v-else-if="!authorized" class="hint">可先编辑草稿，账号就绪后即可发送。<button @click="emit('auth')">查看授权</button></div>
        <div v-if="running" class="running-strip">
          <button @click="emit('detail', running.id)">{{ taskLabel[running.status] }} · {{ running.goal }}</button>
          <button class="stop-task" :disabled="!canControl || !!pending" @click="submit('interrupt')"><CircleStop :size="15"/>中断</button>
        </div>
        <div class="composer">
          <textarea v-model="draft" rows="2" maxlength="32000" aria-label="发送消息"
            :placeholder="'给' + agent.name + '发送消息…'" @keydown="onKey" />
          <div class="compose-controls">
            <button class="chip agent-chip" title="查看智能体与会话" @click="emit('toggleRail')"><Avatar :agent="agent" :size="24"/><span>{{ agent.name }}</span><ChevronDown :size="14"/></button>
            <button class="chip" title="角色记忆" aria-label="角色记忆" @click="emit('memory')"><Brain :size="16"/></button>
            <DeliveryField v-model="delivery" :disabled="!!pending" />
            <div class="runtime" title="模型、推理强度和权限切换暂未接入。当前使用后端配置。">
              <button disabled><Cpu :size="14"/>后端模型</button>
              <button disabled><Gauge :size="14"/>推理强度</button>
              <button disabled><LockKeyhole :size="14"/>只读</button>
              <small>暂不可切换</small>
            </div>
            <button v-if="running" class="btn steer" :disabled="!canControl || !canSend || uncertain" @click="submit('steer')">追加要求</button>
            <button class="send" :disabled="!canSend || !!invalidFile || uncertain" aria-label="发送消息" :title="invalidFile || (running ? '发送为新任务，进入队列' : '发送（Enter）')" @click="submit('send')"><ArrowUp :size="20"/></button>
          </div>
        </div>
      </template>
    </div>
  </section>
</template>
