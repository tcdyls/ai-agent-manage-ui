<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ClipboardCheck, FileText, ListChecks, RefreshCw, Square, TextQuote } from 'lucide-vue-next'
import Artifact from './Artifact.vue'
import TaskCheckpoint from './TaskCheckpoint.vue'
import { canContinue } from './checkpoints'
import { deliveryLabels, isFile } from './delivery'
import { api } from './api'
import { notify, store } from './store'
import { outputFor } from './streams'
import { duration, queueReason, sourceLabel, taskActions, taskLabel, taskOutput, taskTime } from './tasks'
import type { Task, TaskLink, TaskPage, TaskResult } from './types'
import './tasks.css'

const props = defineProps<{ agentId: string, taskId: string, standalone?: boolean }>()
const emit = defineEmits<{
  updated: [task: Task]
  resource: [link: TaskLink]
  approval: [agentId: string, approvalId: string, taskId: string]
  task: [agentId: string, conversationId: string, taskId: string]
}>()

const task = shallowRef<Task>()
const result = shallowRef<TaskResult>()
const loading = ref(false)
const error = ref('')
const progress = ref('')
const instruction = ref('')
const review = ref<'COMPLETED' | 'INTERRUPTED'>()
const pending = ref('')
const checkpoint = ref<InstanceType<typeof TaskCheckpoint>>()
const enabled = computed(() => !!store.agents.find(agent => agent.id === props.agentId)?.enabled)
const continuationId = computed(() => task.value?.sourceType === 'USER' ? task.value.sourceId || undefined : undefined)

const path = computed(() => '/api/tasks/' + encodeURIComponent(props.taskId))
const starting = computed(() => task.value?.status === 'RUNNING' && !task.value.turnId)
const canHandoff = computed(() => task.value?.status === 'COMPLETED' &&
  store.agents.some(a => a.id === props.agentId && a.enabled) &&
  store.agents.some(a => a.id !== props.agentId && a.enabled))
const readOnly = computed(() => {
  const agent = store.agents.find(a => a.id === props.agentId)
  if (!agent?.enabled) return '请先启用助手。'
  const owner = store.conversations[props.agentId]?.find(c => c.id === task.value?.conversationId)
  if (!owner) return '请先从侧栏加载所属会话。'
  if (owner.archived) return '请先恢复已归档的会话。'
  return ''
})
const actions = computed(() => task.value && taskActions(task.value, !readOnly.value))
const approvalId = computed(() => task.value?.approvalId ?? result.value?.approvalId)
const artifactId = computed(() => task.value?.artifactId ?? result.value?.artifactId)
const file = computed(() => !!task.value && isFile(task.value))
const deliveryError: Record<string, string> = {
  APPROVAL_REJECTED: '已拒绝保存，模型原文仍可查看。',
  WRITE_UNCERTAIN: '写入结果不确定，请核对本机文件，不要重复保存。',
  FILE_EXISTS: '目标文件已存在，未覆盖原文件。',
  UNSAFE_PATH: '保存路径异常，未交付文件。',
  WRITE_FAILED: '文件写入失败。',
}
const output = computed(() => task.value && result.value &&
  taskOutput(task.value.status, result.value.output, outputFor(task.value, task.value.id)))

let request = 0
let selection = 0
let poll: ReturnType<typeof setTimeout>
async function load() {
  clearTimeout(poll)
  const current = ++request
  if (!props.taskId) return
  loading.value = true
  error.value = ''
  const agentId = props.agentId
  try {
    const [snapshot, full] = await Promise.all([
      api<Task>(path.value, { agentId }),
      api<TaskResult>(path.value + '/result', { agentId }),
    ])
    if (current !== request) return
    if (snapshot.id !== props.taskId || snapshot.agentId !== agentId ||
        full.task.id !== snapshot.id || full.task.agentId !== agentId || full.task.conversationId !== snapshot.conversationId) {
      throw new Error('任务与会话归属不一致，请刷新后再试。')
    }
    // SSE 刷新不应覆盖用户尚未保存的进度草稿。
    if (!task.value || progress.value === task.value.progress) progress.value = snapshot.progress
    task.value = snapshot
    result.value = full
    if (snapshot.status !== 'PENDING_REVIEW') review.value = undefined
    // 看板没有会话组件补读历史，中途进入或断线时定期用完整结果覆盖，直到终态。
    if (snapshot.status === 'SAVING' || (props.standalone && (snapshot.status === 'RUNNING' || snapshot.status === 'INTERRUPTING'))) {
      poll = setTimeout(load, 5000)
    }
  } catch (cause) {
    if (current === request) error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}

watch([() => props.agentId, () => props.taskId], () => {
  selection++
  task.value = undefined
  result.value = undefined
  pending.value = progress.value = instruction.value = error.value = ''
  review.value = undefined
  load()
}, { immediate: true })
watch(() => store.revision, () => { if (!pending.value) load() })
onBeforeUnmount(() => { request++; selection++; clearTimeout(poll) })

const success = {
  interrupt: '任务状态已更新', resume: '已恢复排队', progress: '进度已保存',
  steer: '已追加要求', review: '已记录核对结论',
}

async function locateBlocker() {
  const owner = selection
  const agentId = props.agentId
  const query = new URLSearchParams({ agentId, page: '1', pageSize: '20' })
  query.append('status', 'WAITING_APPROVAL')
  query.append('status', 'SAVING')
  try {
    // 排队项本身没有审批 ID，阻塞任务可能属于同一助手的另一个会话。
    const page = await api<TaskPage>('/api/tasks?' + query)
    if (owner !== selection) return
    const match = page.items.find(t => t.agentId === agentId && (t.status === 'WAITING_APPROVAL' || t.status === 'SAVING'))
    if (match) emit('task', agentId, match.conversationId, match.taskId)
    else {
      notify('前方任务状态已变化，正在刷新队列')
      await load()
    }
  } catch (cause) {
    notify((cause as Error).message, true)
  }
}

async function update(action: keyof typeof success, body?: object) {
  if (!actions.value?.[action] || pending.value || error.value) return
  if (action === 'review' && file.value && review.value !== 'INTERRUPTED') return
  const owner = selection
  clearTimeout(poll)
  pending.value = action
  request++
  try {
    const snapshot = await api<Task>(path.value + '/' + action, {
      method: action === 'progress' ? 'PUT' : 'POST', agentId: props.agentId, body,
    })
    if (owner === selection) {
      task.value = snapshot
      if (action === 'steer') instruction.value = ''
      if (action === 'progress') progress.value = snapshot.progress
    }
    emit('updated', snapshot)
    notify(success[action])
  } catch (cause) {
    notify((cause as Error).message, true)
  } finally {
    // 409 或网络错误后重新确认当前状态，禁止自动重发操作。
    if (owner === selection) {
      await load()
      if (owner === selection) pending.value = ''
    }
  }
}
</script>

<template>
  <aside class="td-body" :aria-busy="loading">
    <header class="td-head">
      <h2>任务详情</h2>
      <button class="icon-btn" aria-label="刷新任务详情" title="刷新任务详情" :disabled="loading || !!pending || !taskId" @click="load(); checkpoint?.load()">
        <RefreshCw :size="15" />
      </button>
    </header>
    <p v-if="!taskId" class="tk-tip">选择任务后可查看执行情况。</p>
    <p v-else-if="error" class="tk-error" role="alert">{{ error }} <button class="btn" @click="load">重试</button></p>
    <p v-else-if="!task || !result || !actions" class="tk-tip">正在加载任务…</p>
    <!-- 临时断网时保留编辑器实例，刷新失败不清空尚未提交的分项。 -->
    <template v-if="task && result && actions">
      <section>
        <div class="td-owner">
          <strong>{{ result.agentName }}</strong>
          <span class="td-badge" :data-task-status="task.status">{{ starting ? '启动中' : taskLabel[task.status] }}</span>
        </div>
        <p class="tk-tip" :title="task.conversationId">{{ result.conversationTitle }}</p>
        <dl class="td-times">
          <dt>任务来源</dt><dd>{{ sourceLabel(task) || '普通对话' }}</dd>
          <dt>提交时间</dt><dd>{{ taskTime(task.createdAt) }}</dd>
          <dt>等待时长</dt><dd>{{ duration(task.waitingDurationMs) }}</dd>
          <dt>模型耗时</dt><dd>{{ duration(task.durationMs) }}</dd>
          <template v-if="task.modelFinishedAt"><dt>生成结束</dt><dd>{{ taskTime(task.modelFinishedAt) }}</dd></template>
          <template v-if="task.finishedAt"><dt>结束时间</dt><dd>{{ taskTime(task.finishedAt) }}</dd></template>
          <template v-if="task.reviewedAt"><dt>人工核对</dt><dd>{{ taskTime(task.reviewedAt) }}</dd></template>
        </dl>
        <p v-if="task.status === 'QUEUED'" class="td-hint">
          {{ task.agentQueuePosition ? '队列第 ' + task.agentQueuePosition + ' 位。' : '' }}
          {{ task.sourceType === 'MONITOR' && task.restartPaused ? '原分析已失效，请根据最新读数重新判断。' : queueReason[task.queueReason || ''] || '等待调度。' }}
        </p>
        <button v-if="task.status === 'QUEUED' && ['WAITING_APPROVAL', 'SAVING'].includes(task.queueReason || '')"
          class="btn" @click="locateBlocker">定位阻塞任务</button>
        <p v-if="task.status === 'INTERRUPTING'" class="td-hint">已请求中断，等待模型返回最终状态。</p>
        <p v-if="task.errorCode && !task.reviewedAt" class="td-hint">
          {{ task.errorCode }}
          <template v-if="task.errorCode === 'RESUME_FAILED'"> · 会话恢复失败，请核对已有结果和进度，再决定是否在新会话继续。</template>
          <template v-else-if="task.errorCode === 'CONTINUATION_MATERIAL_INVALID'"> · 续接材料校验失败，请从续接记录返回来源任务重新核对。</template>
          <template v-else-if="task.errorCode === 'EMPTY_OUTPUT'"> · 模型没有返回有效内容。</template>
          <template v-else-if="task.errorCode === 'SERVICE_RESTART'"> · 服务重启，执行结果待核对。</template>
          <template v-else-if="deliveryError[task.errorCode]"> · {{ deliveryError[task.errorCode] }}</template>
        </p>
        <p v-if="readOnly" class="tk-tip">{{ readOnly }}</p>
        <div v-if="actions.interrupt" class="td-actions">
          <button v-if="task.status === 'QUEUED' && task.restartPaused && task.sourceType !== 'MONITOR'" class="btn primary"
            :disabled="!!pending || !actions.resume" @click="update('resume')">恢复排队</button>
          <button class="btn" :disabled="!!pending" @click="update('interrupt')">
            <Square :size="13" />{{ task.status === 'RUNNING' ? '停止生成' : '取消排队' }}
          </button>
        </div>
        <template v-if="actions.steer">
          <textarea v-model="instruction" rows="3" maxlength="32000" placeholder="向本轮追加要求" aria-label="追加要求" :disabled="!!pending" />
          <button class="btn" :disabled="!!pending || !instruction.trim()"
            @click="update('steer', { input: instruction })">追加要求</button>
        </template>
      </section>
      <section v-if="canContinue(task) || sourceLabel(task)">
        <div class="td-actions">
          <button v-if="canContinue(task)" class="btn" :disabled="!enabled || !!error"
            @click="emit('resource', { kind: 'continue', task })">在新会话继续</button>
          <button v-if="canContinue(task) || continuationId" class="btn"
            @click="emit('resource', { kind: 'continuations', agentId, id: taskId, continuationId })">续接记录</button>
          <button v-if="task.sourceType === 'MONITOR' && task.sourceId" class="btn"
            @click="emit('resource', { kind: 'advice', agentId, id: task.sourceId })">查看策略建议</button>
          <button v-if="task.sourceType === 'HANDOFF' && task.sourceId" class="btn"
            @click="emit('resource', { kind: 'handoff', agentId, id: task.sourceId })">查看交接详情</button>
          <button v-if="task.status === 'COMPLETED'" class="btn" :disabled="!canHandoff"
            @click="emit('resource', { kind: 'create', task })">发起交接</button>
          <button v-if="task.status === 'COMPLETED' || task.sourceType === 'HANDOFF'" class="btn"
            @click="emit('resource', { kind: 'related', agentId, id: taskId })">交接记录</button>
        </div>
        <p v-if="task.status === 'COMPLETED' && !canHandoff" class="tk-tip">请启用当前智能体和至少一个接收方。</p>
        <p v-if="task.sourceType === 'MONITOR'" class="tk-tip">分析结果可能失效，请在策略建议中核对当前风险。</p>
      </section>
      <section v-if="file">
        <h3><FileText :size="16"/>{{ deliveryLabels[task.deliveryType!] }}</h3>
        <p class="td-text">{{ task.fileName }}</p>
        <p v-if="task.status === 'WAITING_APPROVAL'" class="td-hint">待核对文件与正文。保存前需要批准当前版本。</p>
        <p v-else-if="task.status === 'SAVING'" class="td-hint">已批准，正在保存并核验文件…</p>
        <p v-else-if="task.status === 'CANCELLED' && !task.errorCode" class="tk-tip">任务已取消，未生成文件。</p>
        <button v-if="approvalId" class="btn" :class="{primary: task.status === 'WAITING_APPROVAL'}"
          @click="emit('approval', agentId, approvalId, taskId)">查看审批</button>
        <Artifact v-if="task.status === 'COMPLETED' && artifactId" :key="artifactId"
          :agent-id="agentId" :task-id="taskId" :artifact-id="artifactId" />
      </section>
      <section>
        <h3><ListChecks :size="16" />任务目标</h3>
        <p class="td-text">{{ task.goal }}</p>
        <template v-for="(input, index) in result.additionalInputs" :key="index">
          <p class="tk-tip">追加要求 {{ index + 1 }}</p>
          <p class="td-text">{{ input }}</p>
        </template>
      </section>
      <section>
        <h3><TextQuote :size="16" />{{ file || task.sourceType === 'MONITOR' ? '模型原文' : '任务结果' }}</h3>
        <p v-if="output" class="td-text">{{ output }}</p>
        <p v-else class="tk-tip">暂无已保存的输出</p>
        <div v-if="task.status === 'COMPLETED'" class="td-actions">
          <button class="btn" :disabled="!!error"
            @click="emit('resource', { kind: 'experience', agentId, id: taskId })">记录经验</button>
        </div>
      </section>
      <section>
        <h3><ClipboardCheck :size="16" />任务进度</h3>
        <textarea v-model="progress" rows="3" maxlength="4000" placeholder="记录进度，供后续任务参考" aria-label="任务进度"
          :disabled="!!pending || !actions.progress" />
        <p v-if="!progress && task.progress" class="tk-tip">清空后，同会话后续任务可能沿用较早的进度。</p>
        <div class="td-actions">
          <button class="btn" :disabled="!!pending || !actions.progress || progress === task.progress"
            @click="update('progress', { progress })">保存进度</button>
          <span class="tk-tip">{{ progress.length }} / 4000</span>
        </div>
      </section>
      <TaskCheckpoint ref="checkpoint" :key="taskId" :task="task" :disabled="!!pending || !!readOnly || !!error" />
      <section v-if="task.status === 'PENDING_REVIEW'" class="td-review">
        <h3>人工核对</h3>
        <p class="tk-tip">请核对已有输出和进度。提交后将记录最终状态，无需再次调用模型。</p>
        <p v-if="file" class="td-hint">文件任务只能核对为已中断。请先核对本机文件，系统不会重新写入。</p>
        <label v-else><input v-model="review" type="radio" value="COMPLETED" :disabled="!!pending || !actions.review" />已完成</label>
        <label><input v-model="review" type="radio" value="INTERRUPTED" :disabled="!!pending || !actions.review" />已中断</label>
        <button class="btn primary" :disabled="!actions.review || !!pending || !review"
          @click="update('review', { result: review })">提交核对结论</button>
      </section>
    </template>
  </aside>
</template>
