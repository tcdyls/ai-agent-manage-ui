<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ListChecks, RefreshCw } from 'lucide-vue-next'
import { api, ApiError } from './api'
import { operationLabels, type Approval } from './approvals'
import { canReadModels, loadCatalog, modelName, modelState, selection } from './models'
import { continuable, continueTask, getSteps, sameContinuation, stepLabels, type Step } from './operations'
import { getProject, projectIssue } from './projects'
import { matchesScript } from './skillApprovals'
import { getSkillExecution, scriptSucceeded } from './skillExecutions'
import { notify, refreshAuth, refreshOperations, store } from './store'
import { taskTime } from './tasks'
import type { Task } from './types'

const props = defineProps<{ task: Task, initial?: Promise<Step[]> }>()
const emit = defineEmits<{
  approval: [agentId: string, approvalId: string, taskId: string]
  execution: [agentId: string, executionId: string]
  skillExecution: [agentId: string, executionId: string]
  updated: [task: Task]
}>()
const steps = shallowRef<Step[]>([])
const latest = computed(() => steps.value.at(-1))
const eligible = computed(() => continuable(props.task, steps.value) &&
  (latest.value?.kind === 'SKILL_SCRIPT' ? store.p7 : store.p6))
// 确认固定到用户点选的步骤。刷新可使确认失效，不能把确认转移给后续步骤。
const confirmation = shallowRef<Step>()
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const feedback = ref('')
const missingSnapshot = ref('')
// 未读到步骤不能当作“没有技能操作”，尤其是服务重启后等待用户核对的任务。
const checkedSteps = computed(() => loading.value || error.value ? undefined : steps.value)
defineExpose({ latest, checkedSteps, load })
let request = 0

const blocked = computed(() => {
  const task = props.task
  if (missingSnapshot.value && missingSnapshot.value === latest.value?.approvalId) return '原技能快照已不可用，请另发新任务。'
  if (!store.agents.find(agent => agent.id === task.agentId)?.enabled) return '请先启用所属智能体。'
  const owner = store.conversations[task.agentId]?.find(c => c.id === task.conversationId)
  if (!owner || (owner.projectId ?? null) !== (task.projectId ?? null)) return '请先核对所属会话和项目。'
  if (owner.archived) return '请先恢复已归档的会话。'
  const issue = projectIssue(owner)
  if (issue) return issue
  if (!canReadModels.value || store.auth?.status !== 'READY') return '请先核对账号授权和套餐额度。'
  if (modelState.loading) return '正在核对原模型…'
  const { entry, problem } = selection({ model: task.model ?? null, reasoningEffort: task.reasoningEffort ?? null })
  if (modelState.error || problem) return modelState.error || problem
  if (!entry?.verified || (entry.availability && entry.availability !== 'AVAILABLE')) return '请先确认原模型可用且已通过验证。'
  return ''
})

async function load() {
  if (busy.value) return
  const current = ++request
  const { agentId, id } = props.task
  loading.value = true
  try {
    const list = await (current === 1 && props.initial || getSteps(agentId, id))
    if (current !== request) return
    steps.value = list
    if (!eligible.value || confirmation.value?.approvalId !== latest.value?.approvalId) confirmation.value = undefined
    error.value = ''
  } catch (cause) {
    if (current !== request) return
    confirmation.value = undefined
    error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}

async function submit() {
  const selected = confirmation.value
  const original = props.task
  if (!selected || !eligible.value || blocked.value || loading.value || busy.value || error.value) return
  const current = ++request
  const { agentId, id } = original
  busy.value = true
  feedback.value = ''
  try {
    // 预检只读取现状，不验证模型、不申请新命令，也不借用当前会话的默认值。
    const [task, list, approval, project, execution] = await Promise.all([
      api<Task>('/api/tasks/' + encodeURIComponent(id), { agentId }),
      getSteps(agentId, id),
      api<Approval>('/api/approvals/' + encodeURIComponent(selected.approvalId), { agentId }),
      original.projectId ? getProject(original.projectId) : null,
      selected.kind === 'SKILL_SCRIPT' && selected.executionId ? getSkillExecution(agentId, selected.executionId) : null,
      refreshAuth(), loadCatalog(),
    ])
    if (current !== request) return
    if ((project && !project.available) || blocked.value) throw new Error(blocked.value || '原项目目录不可用，请核对。')
    if (!sameContinuation(original, selected, task, list, approval)) throw new Error('原步骤或审批已变化，未提交继续请求。')
    if (selected.kind === 'SKILL_SCRIPT' && (!store.p7 || !execution || !scriptSucceeded(execution) ||
        execution.projectId !== (task.projectId ?? null) || approval.deliveryType !== 'SKILL_SCRIPT' ||
        !approval.skillScript || !matchesScript(approval, execution))) {
      throw new Error('未能确认本次脚本已核验成功，请核对执行记录。')
    }
    const updated = await continueTask(agentId, id, selected.approvalId)
    if (updated.id !== id || updated.agentId !== agentId || updated.conversationId !== original.conversationId ||
        updated.projectId !== original.projectId || updated.model !== original.model) {
      throw new Error('返回的任务与原任务不一致，请核对任务详情。')
    }
    if (current !== request) return
    emit('updated', updated)
    notify('已受理继续请求，后续操作仍需审批。')
  } catch (cause) {
    if (current !== request) return
    if (cause instanceof ApiError && cause.code === 'SKILL_SNAPSHOT_MISSING') {
      missingSnapshot.value = selected.approvalId
    } else {
      feedback.value = cause instanceof ApiError && cause.code === 'STEP_NOT_CONTINUABLE'
        ? '该步骤已继续或已有新审批，请核对最新记录。'
        : (cause as Error).message + ' 请核对任务状态，系统不会自动重发。'
    }
    // 409 和网络超时都只重查任务、步骤。禁止自动改用新审批 ID 重发。
    store.revision++
  } finally {
    if (current === request) {
      confirmation.value = undefined
      busy.value = false
      refreshOperations()
    }
  }
}

watch(() => props.task.id, () => {
  request++
  steps.value = []
  confirmation.value = undefined
  error.value = feedback.value = ''
  missingSnapshot.value = ''
  busy.value = false
})
watch([() => props.task.id, () => props.task.status, () => props.task.approvalId, () => store.operationRevision],
  load, { immediate: true })
onBeforeUnmount(() => { request++ })
</script>

<template>
  <section v-if="steps.length || error || feedback" class="td-steps">
    <h3><ListChecks :size="16" />{{ store.p7 ? '操作步骤' : '项目步骤' }}
      <button class="icon-btn" :aria-label="store.p7 ? '刷新操作步骤' : '刷新项目步骤'" :disabled="loading || busy" @click="load"><RefreshCw :size="14" /></button>
    </h3>
    <p v-if="error" role="alert" class="tk-error">{{ error }}</p>
    <article v-for="step in steps" :key="step.stepNo" class="td-step" :data-step-no="step.stepNo">
      <strong>第 {{ step.stepNo }} 步 · {{ operationLabels[step.kind] || step.kind }}</strong>
      <p class="tk-tip">{{ stepLabels[step.status] }} · {{ taskTime(step.finishedAt ?? step.createdAt) }}</p>
      <p v-if="step.errorCode">{{ step.errorCode }}</p>
      <details v-if="step.summary">
        <summary>操作摘要</summary>
        <p class="td-text">{{ step.summary }}</p>
      </details>
      <p v-if="step.continued" class="tk-tip">{{ step.autoContinue ? '已自动继续' : '已手动继续' }}</p>
      <p v-else-if="step.autoContinue" class="tk-tip">已选择自动继续，尚未进入下一轮。</p>
      <p v-if="step.status === 'PENDING_REVIEW'" class="td-hint">请在审批中核对实际结果和本机状态。此步骤不会自动重试。</p>
      <div class="td-actions">
        <button class="btn" :disabled="busy" @click="emit('approval', task.agentId, step.approvalId, task.id)">查看第 {{ step.stepNo }} 步审批</button>
        <button v-if="step.kind === 'SKILL_SCRIPT' && step.executionId && store.p7" class="btn" :disabled="busy"
          @click="emit('skillExecution', task.agentId, step.executionId)">查看第 {{ step.stepNo }} 步脚本执行</button>
        <button v-else-if="step.kind === 'PROJECT_COMMAND' && step.executionId" class="btn" :disabled="busy"
          @click="emit('execution', task.agentId, step.executionId)">查看第 {{ step.stepNo }} 步日志</button>
      </div>
    </article>
    <p v-if="feedback" class="td-hint" role="alert">{{ feedback }}</p>
    <template v-if="eligible && latest && !error">
      <p v-if="blocked && !busy" class="td-hint">{{ blocked }}</p>
      <div v-if="confirmation" class="td-hint">
        确认用第 {{ confirmation.stepNo }} 步的结果继续原任务？将使用原模型 {{ modelName(task.model!) }}{{ task.reasoningEffort ? ' · ' + task.reasoningEffort : '' }}，
        保留当前会话{{ task.projectId ? '和项目' : '' }}，并消耗模型用量。新操作仍需审批。
        <p v-if="confirmation.kind === 'SKILL_SCRIPT'">仅提供批准范围内的脱敏摘要，沿用原技能版本，不重新执行脚本。</p>
        <div class="td-actions">
          <button class="btn" :disabled="busy" @click="confirmation = undefined">取消</button>
          <button class="btn primary" :disabled="loading || busy || !!blocked" @click="submit">确认继续</button>
        </div>
      </div>
      <div v-else class="td-actions">
        <button class="btn primary" :disabled="loading || busy || !!blocked" @click="confirmation = latest">继续原任务</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.td-steps h3 button { margin-left:auto }
.td-step { padding:12px; margin-top:9px; background:var(--tint); border-radius:11px; line-height:1.6 }
.td-step summary { margin-top:6px; cursor:pointer }
.td-step details p { max-height:14em; overflow:auto; white-space:pre-wrap }
</style>
