<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink, FilePenLine, FileText, RefreshCw, Terminal, X } from 'lucide-vue-next'
import { api, ApiError } from './api'
import {
  approvalLabels, approvalOutcome, approvalQuery, approvalStep, approvalTypes, canAutoContinue, canDecide, decisionBody, isProjectApproval,
  isPlatformApproval, operationLabels, revisionBody, revisionError, samePreview,
  type Approval, type ApprovalCounts, type ApprovalItem, type ApprovalStatus, type Revision,
} from './approvals'
import Artifact from './Artifact.vue'
import ProjectOperation from './ProjectOperation.vue'
import SkillApproval from './SkillApproval.vue'
import SkillScriptApproval from './SkillScriptApproval.vue'
import { approvalBlock, approvalFailure, isSkillApproval, readScriptPackage, validSkillScope, type ScriptPackage } from './skillApprovals'
import { getChanges, getSteps, type FileChange, type Step } from './operations'
import { getProject, type Project } from './projects'
import { changeDelivery } from './delivery'
import { refreshApprovals, refreshNotifications, refreshOperations, refreshProjects, refreshSkillViews, store } from './store'
import { taskLabel, taskTime } from './tasks'
import type { Task } from './types'
import './approvals.css'

const emit = defineEmits<{
  task: [agentId: string, conversationId: string, taskId: string]
  execution: [agentId: string, executionId: string]
  skillExecution: [agentId: string, executionId: string]
  skill: [agentId: string, skillId: string, version: number]
}>()
type Target = { agentId: string, id: string, taskId?: string }
type Decision = 'approve' | 'reject' | 'cancel'
type Page = { items: ApprovalItem[], page: number, pageSize: number, total: number }
const dialog = ref<HTMLDialogElement>()
const body = ref<HTMLElement>()
const agentFilter = ref('')
const taskFilter = ref('')
const typeFilter = ref<ApprovalItem['deliveryType'] | ''>('')
const status = ref<ApprovalStatus | ''>('PENDING')
const statuses = Object.keys(approvalLabels) as ApprovalStatus[]
const page = ref(1)
const data = shallowRef<Page>()
const counts = shallowRef<ApprovalCounts>()
const pages = computed(() => data.value ? Math.max(1, Math.ceil(data.value.total / data.value.pageSize)) : 1)
const target = shallowRef<Target>()
const item = shallowRef<Approval>()
const task = shallowRef<Task>()
const project = shallowRef<Project>()
const step = shallowRef<Step>()
const changes = shallowRef<FileChange[]>([])
const snapshot = shallowRef<ScriptPackage>()
const packageError = ref('')
const packageChanged = ref(false)
const autoContinue = ref(false)
const editing = ref<Revision>()
const confirm = ref<Decision>()
const error = ref('')
const feedback = ref('')
const failed = ref(false)
const loading = ref(false)
const busy = ref(false)
const latest = computed(() => task.value?.approvalId && task.value.approvalId !== item.value?.id ? task.value.approvalId : '')
const projectItem = computed(() => item.value && isProjectApproval(item.value) ? item.value : undefined)
const skillItem = computed(() => item.value && isSkillApproval(item.value) ? item.value : undefined)
const platform = computed(() => item.value && isPlatformApproval(item.value) ? item.value : undefined)
const scopeValid = computed(() => !!skillItem.value && validSkillScope(skillItem.value))
const skillIssue = computed(() => {
  const skill = skillItem.value
  if (!skill) return ''
  if (!store.p7) return '技能审批能力尚未确认，请重新同步后再操作。'
  if (packageChanged.value) return '冻结执行包已变化，请拒绝后重新申请。'
  if (!store.agents.find(a => a.id === skill.agentId)?.enabled) return '请先启用所属智能体。'
  const issue = approvalBlock(skill, store.skillCapabilities)
  if (issue) return issue
  if (skill.deliveryType === 'SKILL_SCRIPT' && !snapshot.value) return '核对冻结脚本后才能批准。'
  return ''
})
const verb = computed(() => {
  if (skillItem.value) return skillItem.value.deliveryType === 'SKILL_SCRIPT' ? '运行' : '保存'
  if (!projectItem.value) return '保存'
  return projectItem.value.deliveryType === 'PROJECT_COMMAND' ? '执行' : '修改'
})
const pending = computed(() => !!item.value && !!task.value && (!projectItem.value || (store.p5 && store.p6 !== null)) &&
  (!step.value || step.value.status === 'PENDING') && canDecide(item.value, task.value, !!store.p6, !!store.p7))
const offerContinue = computed(() => !!item.value && !!task.value && confirm.value === 'approve' &&
  canAutoContinue(item.value, task.value, !!store.p6, !!store.p7))
watch(offerContinue, enabled => { if (!enabled) autoContinue.value = false })
const unavailable = computed(() => (!!projectItem.value && !project.value?.available) || !!skillIssue.value)
const validation = computed(() => platform.value && editing.value ? revisionError(platform.value, editing.value) : '')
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
  target.value = item.value = task.value = project.value = editing.value = confirm.value = undefined
  step.value = undefined
  changes.value = []
  snapshot.value = undefined
  packageError.value = ''
  packageChanged.value = false
  autoContinue.value = false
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
  typeFilter.value = ''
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

function goToSkill(agentId: string, skillId: string, version: number) {
  dialog.value?.close()
  emit('skill', agentId, skillId, version)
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
  let ownerProject: Project | undefined
  if (isProjectApproval(preview)) {
    const id = preview.projectOperation?.projectId
    if (!id || id !== current.projectId) throw new Error('审批与任务的项目不一致，请核对来源。')
    try {
      ownerProject = await getProject(id)
    } catch (cause) {
      // 移除项目后仍需展示历史执行结果，不能按相同路径改查重新登记的项目。
      if (!(cause instanceof ApiError && cause.code === 'PROJECT_NOT_FOUND')) throw cause
    }
  }
  return { preview, current, ownerProject }
}

async function load() {
  const sequence = ++request
  clearTimeout(timer)
  error.value = ''
  loading.value = true
  try {
    if (!target.value) {
      const paths = approvalQuery(agentFilter.value, taskFilter.value, status.value, page.value, store.p7 ? typeFilter.value : '')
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
    const { preview, current, ownerProject } = await readPreview(target.value)
    if (sequence !== request) return
    // 事件只触发重查所看版本，不把旧通知或未确认的弹窗跳转到其他版本。
    if (item.value && !samePreview(item.value, preview)) throw new Error('预览内容发生变化，请返回列表重新打开。')
    if (store.p6 && isProjectApproval(preview)) {
      const { agentId, taskId, id } = preview
      const [steps, files] = await Promise.all([
        getSteps(agentId, taskId),
        preview.deliveryType === 'PROJECT_COMMAND' ? [] : getChanges(agentId, taskId),
      ])
      if (sequence !== request) return
      step.value = approvalStep(preview, steps)
      // 同一任务后续步骤可能再次变更同一个文件，旧版本不能显示新一轮的写入结果。
      changes.value = files.filter(file => file.approvalId === id)
    } else if (store.p7 && isSkillApproval(preview)) {
      const steps = await getSteps(preview.agentId, preview.taskId)
      if (sequence !== request) return
      step.value = approvalStep(preview, steps)
      if (preview.deliveryType === 'SKILL_SCRIPT' && validSkillScope(preview) && !snapshot.value && !packageChanged.value) {
        try {
          const pack = await readScriptPackage(preview)
          if (sequence !== request) return
          snapshot.value = pack
          packageError.value = ''
        } catch (cause) {
          if (sequence !== request) return
          packageError.value = (cause as Error).message
        }
      }
    } else {
      step.value = undefined
      changes.value = []
    }
    item.value = preview
    task.value = current
    if (project.value?.rootPath !== ownerProject?.rootPath) confirm.value = undefined
    project.value = ownerProject
    if (!pending.value || (confirm.value === 'approve' && unavailable.value)) confirm.value = undefined
    if (step.value?.status === 'RUNNING' || preview.taskStatus === 'SAVING' || current.status === 'SAVING') timer = setTimeout(load, 3000)
  } catch (cause) {
    if (sequence !== request) return
    confirm.value = undefined
    error.value = (cause as Error).message
  } finally {
    if (sequence === request) loading.value = false
  }
}

function edit(current: Approval) {
  if (!isPlatformApproval(current)) return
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
  if (action === 'scope' ? !editing.value || validation.value || !isPlatformApproval(viewed) : confirm.value !== action) return
  if (action === 'approve' && unavailable.value) return
  const continueAfter = action === 'approve' && autoContinue.value && offerContinue.value
  const originalModel = task.value?.model
  busy.value = true
  confirm.value = undefined
  feedback.value = ''
  failed.value = false
  const { agentId, taskId, id, version } = viewed
  const path = '/api/approvals/' + encodeURIComponent(id)
  try {
    // 取消按任务而非版本生效，和审批一样在写请求前核对版本、归属和任务状态。
    const { preview, current, ownerProject } = await readPreview(viewed)
    if (!samePreview(viewed, preview) || (isProjectApproval(preview) && (!store.p5 || store.p6 === null)) ||
      !canDecide(preview, current, !!store.p6, !!store.p7) ||
      (continueAfter && current.model !== originalModel)) {
      throw new Error('申请已变化，本次操作未提交。请重新核对当前版本。')
    }
    // 项目可能在用户核对期间失效。仍允许拒绝或取消，禁止下发实际操作。
    if (action === 'approve' && isProjectApproval(preview) &&
      (!ownerProject?.available || ownerProject.rootPath !== project.value?.rootPath)) {
      throw new Error('项目目录已变化或不可用，请核对原目录。')
    }
    if (action === 'approve' && isSkillApproval(preview)) {
      if (skillIssue.value || current.projectId !== task.value?.projectId) throw new Error(skillIssue.value || '任务所属项目已改变。')
      if (preview.deliveryType === 'SKILL_SCRIPT') {
        const pack = await readScriptPackage(preview)
        if (!snapshot.value || pack.text !== snapshot.value.text ||
            JSON.stringify(pack.files) !== JSON.stringify(snapshot.value.files)) {
          packageChanged.value = true
          throw new Error('冻结执行包已变化，本次未批准。请重新核对申请。')
        }
      }
    }
    if (action === 'scope') {
      if (!editing.value || !isPlatformApproval(viewed)) return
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
      const body = decisionBody(preview, current, !!store.p6, continueAfter, !!store.p7)
      const result = await api<Approval>(path + '/' + action, { method: 'POST', agentId, body, skillReview: isSkillApproval(preview) })
      if (result.id !== id || result.version !== version || result.agentId !== agentId || result.taskId !== taskId ||
          result.status !== (action === 'approve' ? 'APPROVED' : 'REJECTED')) throw new Error('未确认本次审批决定，请核对当前申请。')
      feedback.value = action === 'approve' ? '已批准此版本，实际结果见下方。' : '已拒绝本次申请。'
    }
  } catch (cause) {
    failed.value = true
    feedback.value = approvalFailure(cause) + ' 请核对当前状态，系统不会自动重发。'
    // 提交按钮位于长差异末尾，失效后将用户带回本次拒绝执行的原因。
    if (cause instanceof ApiError && cause.code === 'SKILL_APPROVAL_STALE' && body.value) body.value.scrollTop = 0
  } finally {
    refreshApprovals()
    if (isProjectApproval(viewed)) {
      if (store.p6) refreshOperations()
      refreshNotifications()
      if (action === 'approve') void refreshProjects()
    } else if (isSkillApproval(viewed)) {
      refreshOperations()
      refreshNotifications()
      if (viewed.deliveryType === 'SKILL_CHANGE' && action === 'approve') refreshSkillViews()
    }
    store.revision++
    if (dialog.value?.open) await load()
    busy.value = false
  }
}

watch([() => store.approvalRevision, () => store.projectRevision, () => store.operationRevision, () => store.p6, () => store.p7],
  ([approval], [previous]) => {
    if (dialog.value?.open && !busy.value && (approval !== previous || projectItem.value || skillItem.value)) load()
  })
watch(() => store.agents, (agents, old) => {
  const id = target.value?.agentId || agentFilter.value
  if (id && old.some(a => a.id === id) && !agents.some(a => a.id === id)) dialog.value?.close()
})
onBeforeUnmount(clearSelection)
</script>

<template>
  <dialog ref="dialog" class="ap-dialog" :class="{ 'ap-skill': skillItem }" aria-label="审批中心" @close="clearSelection" @cancel="busy && $event.preventDefault()">
    <header class="ap-line ap-header">
      <button v-if="target" class="icon-btn" aria-label="返回列表" :disabled="busy" @click="show()"><ArrowLeft :size="18" /></button>
      <h2>{{ !target ? '审批中心' : skillItem ? approvalTypes[skillItem.deliveryType] : projectItem ? '项目操作审批' : platform ? '文件审批' : '审批详情' }}</h2>
      <button class="icon-btn" aria-label="刷新审批" :disabled="busy || loading" @click="load"><RefreshCw :size="16" /></button>
      <button class="icon-btn" aria-label="关闭审批中心" :disabled="busy" @click="dialog?.close()"><X :size="18" /></button>
    </header>
    <div ref="body" class="ap-body" :aria-busy="loading || busy">
      <p v-if="error" role="alert" class="ap-error">{{ error }} <button class="btn" :disabled="busy || loading" @click="load">重试</button></p>
      <template v-if="!target">
        <div class="ap-filters" :class="{ 'ap-with-type': store.p7 }">
          <select v-model="agentFilter" class="field" aria-label="审批助手" @change="filter(status)">
            <option value="">全部助手</option>
            <option v-for="a in store.agents" :key="a.id" :value="a.id">{{ agentName(a.id) }}</option>
          </select>
          <select v-if="store.p7" v-model="typeFilter" class="field" aria-label="审批类型" @change="filter(status)">
            <option value="">全部类型</option>
            <option v-for="(label, key) in approvalTypes" :key="key" :value="key">{{ label }}</option>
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
            <Terminal v-if="entry.deliveryType === 'PROJECT_COMMAND' || entry.deliveryType === 'SKILL_SCRIPT'" :size="21" />
            <FilePenLine v-else-if="entry.deliveryType === 'PROJECT_FILE' || entry.deliveryType === 'PROJECT_FILE_BATCH' || entry.deliveryType === 'SKILL_CHANGE'" :size="21" />
            <FileText v-else :size="21" />
            <span class="ap-item-name">
              <strong>{{ entry.fileName || approvalTypes[entry.deliveryType] || '未知审批类型' }}</strong>
              <small>{{ approvalTypes[entry.deliveryType] || entry.deliveryType }} · {{ agentName(entry.agentId) }} · 第 {{ entry.version }} 版 · {{ taskTime(entry.createdAt) }}</small>
            </span>
            <span class="ap-tag" :data-approval="entry.status">{{ approvalLabels[entry.status] }}</span>
            <ChevronRight :size="15" />
          </button>
          <p v-if="!data.items.length" class="ap-empty">{{ status === 'PENDING' ? '暂无待审批的申请' : '没有符合条件的审批记录' }}</p>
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
          <h3>{{ skillItem?.skillChange?.name || skillItem?.skillScript?.name || item.fileName || item.deliveryType }}</h3>
          <span>{{ skillItem ? '审批' : '' }}第 {{ item.version }} 版</span>
          <span class="ap-tag" :data-approval="item.status">{{ approvalLabels[item.status] }}</span>
        </div>
        <p class="ap-note">{{ agentName(item.agentId) }} · {{ approvalTypes[item.deliveryType] || '未知审批类型' }} · {{ taskTime(item.createdAt) }}</p>
        <p class="ap-outcome" :class="{ 'ap-warning': latest || item.errorCode }">
          {{ approvalOutcome(item, step, !!latest) }}
          <span v-if="!skillItem && item.errorCode && item.status === 'APPROVED'">{{ item.errorCode }}</span>
          <button v-if="latest" class="btn" :disabled="busy" @click="show({ ...target, id: latest })">查看最新版</button>
        </p>
        <div class="ap-line ap-task" v-if="task">
          <strong>{{ task.goal }}</strong>
          <button class="btn" :disabled="busy" @click="goToTask(item)">进入任务<ExternalLink :size="14" /></button>
        </div>
        <p class="ap-note">任务当前状态　{{ (projectItem || item.deliveryType === 'SKILL_SCRIPT') && item.taskStatus === 'SAVING' ? '执行中' : taskLabel[item.taskStatus] }} · 任务 ID {{ item.taskId }}</p>
        <ProjectOperation v-if="projectItem" :item="projectItem" :project="project" :step="step" :changes="changes"
          :p6="!!store.p6" @execution="id => emit('execution', projectItem!.agentId, id)" />
        <SkillApproval v-else-if="scopeValid && skillItem?.deliveryType === 'SKILL_CHANGE'" :item="skillItem" @skill="goToSkill" />
        <SkillScriptApproval v-else-if="scopeValid && skillItem?.deliveryType === 'SKILL_SCRIPT'"
          :key="skillItem.id" :item="skillItem" :step="step" :snapshot="snapshot" :load-problem="packageError"
          @execution="(owner, id) => emit('skillExecution', owner, id)" @retry="load" />
        <dl v-else-if="platform" class="ap-meta">
          <dt>保存位置</dt><dd>{{ item.relativePath }}</dd>
          <dt>影响范围</dt><dd>{{ item.impact }}</dd>
          <dt>核验方式</dt><dd>{{ item.verification }}</dd>
          <dt>UTF-8</dt><dd>{{ item.sizeBytes }} 字节</dd>
          <dt>SHA-256</dt><dd><code>{{ item.sha256 }}</code></dd>
        </dl>
        <p v-else-if="skillItem" class="ap-error">技能申请信息不完整或超出可审批范围，请重新核对。</p>
        <form v-if="editing && pending && platform" class="ap-editor" @submit.prevent="submit('scope')">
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
          <template v-if="platform">
            <h3>交付正文</h3>
            <pre class="ap-content">{{ item.content }}</pre>
            <Artifact v-if="item.status === 'APPROVED' && item.taskStatus === 'COMPLETED' && item.artifactId"
              :agent-id="item.agentId" :task-id="item.taskId" :artifact-id="item.artifactId" />
          </template>
          <p v-else-if="projectItem && item.status === 'PENDING' && store.p6 === null" class="ap-warning">项目执行能力尚未确认，请重新同步后再审批。</p>
          <p v-else-if="skillIssue && item.status === 'PENDING'" class="ap-warning">{{ skillIssue }}</p>
          <p v-else-if="item.status === 'PENDING' && !pending" class="ap-warning">当前申请与任务状态或操作范围不一致，请重新核对。</p>
          <p v-if="pending && projectItem && unavailable" class="ap-warning">项目不可用，请检查原目录。仍可拒绝或取消本次申请。</p>
          <template v-if="pending && !error">
            <div v-if="confirm" class="ap-confirm">
              <p v-if="confirm === 'approve' && projectItem">仅批准在「{{ project?.name }}」中执行一次上述第 {{ item.version }} 版{{ approvalTypes[item.deliveryType] }}操作「{{ item.fileName }}」？</p>
              <p v-else-if="confirm === 'approve' && skillItem?.skillChange">
                确认将以上差异保存到「{{ agentName(item.agentId) }}」的专属技能「{{ skillItem.skillChange.name }}」？
                <strong v-if="skillItem.skillChange.writeBack">将写回原目录 {{ skillItem.skillChange.externalPath }}。</strong>
              </p>
              <p v-else-if="confirm === 'approve' && skillItem?.skillScript">
                仅批准按以上参数运行一次「{{ skillItem.skillScript.name }}」v{{ skillItem.skillScript.skillVersion }} 的 {{ skillItem.skillScript.relativePath }}？不会写回项目。
              </p>
              <p v-else-if="confirm === 'approve'">确认将已预览的第 {{ item.version }} 版保存为「{{ item.fileName }}」？</p>
              <p v-else-if="confirm === 'reject'">拒绝第 {{ item.version }} 版将关闭任务，原文会保留。</p>
              <p v-else>取消整个任务会关闭待审批申请，原文会保留。</p>
              <label v-if="offerContinue" class="ap-auto">
                <input v-model="autoContinue" type="checkbox" aria-label="完成后继续分析" :disabled="busy || loading" />
                <span>完成后继续分析
                  <small v-if="skillItem">仅执行成功并核验通过后，将上方范围内的脱敏摘要交给原模型继续分析，会消耗模型用量。每步仍须审批，连续自动继续最多 5 次。</small>
                  <small v-else>操作成功或命令返回非零退出码后，使用原模型继续本任务，会消耗模型用量。超时或待核对时停止。每步仍须审批，连续自动继续最多 5 次。</small>
                </span>
              </label>
              <div class="ap-line ap-actions">
                <button class="btn" :disabled="busy" @click="confirm = undefined">返回预览</button>
                <button class="btn" :class="confirm === 'approve' ? 'primary' : 'danger'" :disabled="loading || busy || (confirm === 'approve' && unavailable)"
                  @click="submit(confirm)">{{ confirm === 'approve' ? '确认' + verb : confirm === 'reject' ? '确认拒绝' : '确认取消任务' }}</button>
              </div>
            </div>
            <div v-else class="ap-line ap-actions">
              <button class="btn" :disabled="busy || loading" @click="confirm = 'cancel'">取消任务</button>
              <button v-if="platform" class="btn" :disabled="busy || loading" @click="edit(item)">修改范围</button>
              <button class="btn" :disabled="busy || loading" @click="confirm = 'reject'">{{ platform ? '拒绝保存' : '拒绝申请' }}</button>
              <button class="btn primary" :disabled="busy || loading || unavailable" @click="confirm = 'approve'">批准{{ verb }}</button>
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
