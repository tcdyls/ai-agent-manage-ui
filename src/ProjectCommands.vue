<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ChevronRight, RefreshCw, Terminal, X } from 'lucide-vue-next'
import { api, ApiError } from './api'
import { allowedCommand, executions, executionLabels, gitWrites, templates, type Capabilities, type Execution, type ExecutionPage } from './commands'
import type { Approval } from './approvals'
import { projectIssue, projectPath, projectTitle } from './projects'
import { refreshApprovals, refreshOperations, store } from './store'
import { taskTime } from './tasks'
import type { Conversation } from './types'

const props = defineProps<{ conversation: Conversation }>()
const emit = defineEmits<{
  close: []
  approval: [agentId: string, approvalId: string, taskId: string]
  execution: [agentId: string, executionId: string]
}>()
const { id, projectId, agentId } = props.conversation
const project = projectPath(projectId!)
const dialog = ref<HTMLDialogElement>()
const agent = computed(() => store.agents.find(item => item.id === agentId))
const thread = computed(() => store.conversations[agentId]?.find(item => item.id === id))
const caps = shallowRef<Capabilities>()
const panel = ref<'申请命令' | '执行记录' | 'Git 快照'>('申请命令')
const command = ref('')
const files = ref('')
const message = ref('')
const modules = ref('')
const tests = ref('')
const make = ref(false)
const skip = ref(false)
const clean = ref(false)
const reason = ref('')
const impact = ref('')
const verification = ref('')
const busy = ref(false)
const loading = ref(false)
const uncertain = ref(false)
const error = ref('')
const selectedTask = ref('')
const taskFilter = ref('')
const records = shallowRef<ExecutionPage>()
const snapshot = shallowRef<Execution>()
const page = ref(1)
let version = 0

const options = computed(() => caps.value ? templates(caps.value) : [])
const mutating = computed(() => gitWrites.includes(command.value))
const commit = computed(() => command.value === 'git commit -m')
const build = computed(() => command.value.startsWith('mvn ') && command.value !== 'mvn --version')
const canTest = computed(() => ['mvn test', 'mvn package', 'mvn verify'].includes(command.value))
const args = computed(() => {
  // 只拆分固定模板。用户输入的文件名、提交信息和模块列表各自作为完整参数。
  const parts = command.value.split(' ')
  if (commit.value) return [...parts, message.value.trim()]
  if (mutating.value) return [...parts, ...files.value.split('\n').map(s => s.trim()).filter(Boolean)]
  if (!build.value) return parts
  const result = ['mvn']
  if (modules.value.trim()) {
    result.push('-pl', modules.value.trim())
    if (make.value) result.push('-am')
  }
  if (clean.value) result.push('clean')
  result.push(parts[1])
  if (canTest.value && skip.value) result.push('-DskipTests')
  else if (canTest.value && tests.value.trim()) result.push('-Dtest=' + tests.value.trim())
  return result
})
const lock = computed(() => {
  if (!thread.value || thread.value.projectId !== projectId || thread.value.archived || !agent.value?.enabled) return '请先选择已启用助手下可写的项目会话。'
  if (agent.value.status !== 'IDLE') return '助手有未完成任务，请先处理后再申请。'
  if (!store.p6 || projectIssue(thread.value)) return projectIssue(thread.value) || '请先重新连接服务。'
  if (uncertain.value) return '提交结果不确定，请先在审批中心核对，避免重复提交。'
  if (!options.value.includes(command.value)) return '请刷新项目能力并重新选择。'
  if (!allowedCommand(args.value)) return '请核对文件路径、提交说明或构建参数。'
  if (![reason.value, impact.value, verification.value].every(s => !!s.trim() && s.length <= 2000)) return '请填写三项说明。'
  return ''
})

watch(command, value => {
  reason.value = '在当前项目申请 ' + value
  impact.value = mutating.value ? commit.value ? '依据已核对的暂存差异创建本地提交。' : '只变更下列文件的暂存状态，保留工作区文件。'
    : build.value ? '离线副本中执行项目代码，可能保留构建产物和报告。' : '只查询所选项目或本机工具信息。'
  verification.value = '核对退出码和执行日志。' + (mutating.value ? '另行申请 Git 状态并复查。' : '')
})

async function load() {
  const request = ++version
  error.value = ''
  loading.value = true
  try {
    if (panel.value === '申请命令') {
      const result = await api<Capabilities>(project + '/capabilities')
      if (request !== version) return
      caps.value = result
      if (!command.value) command.value = options.value[0]
    } else if (panel.value === '执行记录') {
      const result = await executions(agentId, projectId!, taskFilter.value, page.value)
      if (request !== version) return
      if (result.items.some(row => row.projectId !== projectId || (taskFilter.value && row.taskId !== taskFilter.value))) {
        throw new Error('执行记录与查询条件不符，请刷新。')
      }
      records.value = result
    } else {
      const result = await api<Execution>(project + '/git/status', { agentId })
      if (request !== version) return
      if (result.projectId !== projectId || result.status !== 'SUCCEEDED') throw new Error('快照与当前项目不符。')
      snapshot.value = result
    }
  } catch (cause) {
    if (request !== version) return
    if (panel.value === '申请命令') caps.value = undefined
    error.value = cause instanceof ApiError && cause.code === 'GIT_STATUS_NOT_FOUND'
      ? '暂无成功的 Git 状态记录。请另行申请并批准 git status。' : (cause as Error).message
  } finally {
    if (request === version) loading.value = false
  }
}

function list(number: number) {
  page.value = number
  records.value = undefined
  void load()
}

// 预览会创建等待审批的独立任务，只有用户提交表单才能发起一次。
async function submit() {
  if (busy.value || loading.value || lock.value || panel.value !== '申请命令') return
  busy.value = true
  error.value = ''
  try {
    const approval = await api<Approval>(project + '/commands/preview', { method: 'POST', agentId, body: {
      conversationId: id, command: args.value, reason: reason.value.trim(), impact: impact.value.trim(), verification: verification.value.trim(),
    } })
    uncertain.value = true
    if (approval.agentId !== agentId || approval.conversationId !== id || approval.deliveryType !== 'PROJECT_COMMAND' ||
        approval.projectOperation?.projectId !== projectId) throw new Error('申请与项目不匹配，请前往审批中心核对。')
    refreshApprovals()
    refreshOperations()
    store.revision++
    dialog.value?.close()
    emit('approval', agentId, approval.id, approval.taskId)
  } catch (cause) {
    uncertain.value ||= !(cause instanceof ApiError) || !cause.status || cause.status >= 500
    error.value = cause instanceof ApiError && cause.code === 'GIT_REVIEW_REQUIRED'
      ? '请由同一助手依次申请并批准指定文件暂存、git diff --cached，核对完整差异后再申请提交。'
      : (cause as Error).message
  } finally {
    busy.value = false
  }
}

watch(panel, () => { records.value = snapshot.value = undefined; page.value = 1; void load() })
watch(() => store.operationRevision, () => { if (!busy.value && panel.value !== '申请命令') void load() })
watch(() => store.projectRevision, () => { if (!busy.value && panel.value === '申请命令') void load() })
onMounted(() => { dialog.value?.showModal(); void load() })
onBeforeUnmount(() => { version++ })
</script>

<template>
  <dialog ref="dialog" aria-label="项目命令" class="command-dialog" @close="emit('close')" @cancel="busy && $event.preventDefault()">
    <header>
      <Terminal :size="18"/><h2>项目命令</h2>
      <button class="icon-btn" aria-label="刷新项目命令" :disabled="loading || busy" @click="load"><RefreshCw :size="15"/></button>
      <button class="icon-btn" aria-label="关闭项目命令" :disabled="busy" @click="dialog?.close()"><X :size="18"/></button>
    </header>
    <div class="cmd-body">
      <strong>{{ projectTitle(conversation) }}</strong>
      <p>{{ agent?.name }} · {{ conversation.title }}</p>
      <nav class="cmd-nav">
        <button v-for="name in (['申请命令', '执行记录', 'Git 快照'] as const)" :key="name"
          v-show="name !== 'Git 快照' || caps?.git" :disabled="busy" :aria-pressed="panel === name" @click="panel = name">{{ name }}</button>
      </nav>
      <p v-if="error" role="alert" class="cmd-alert">{{ error }}</p>
      <p v-if="loading" role="status">正在读取…</p>
      <form v-if="panel === '申请命令' && caps" @submit.prevent="submit">
        <fieldset :disabled="busy">
          <label>命令模板<select v-model="command" class="field" aria-label="命令模板">
            <option v-for="item in options" :key="item" :value="item">{{ item }}</option>
          </select></label>
          <template v-if="mutating">
            <p class="cmd-alert">每次操作都要单独批准。提交前，同一助手须依次批准指定文件的暂存和 git diff --cached。</p>
            <label v-if="commit">提交说明<input v-model="message" class="field" aria-label="提交说明" maxlength="300" /></label>
            <label v-else>文件路径<textarea v-model="files" class="field" aria-label="文件路径" rows="3" placeholder="每行一个相对文件路径，使用 / 分隔，最多 20 个"></textarea></label>
          </template>
          <template v-if="build">
            <p class="cmd-alert">离线 Maven 构建会在隔离副本执行项目代码，保留的构建结果可能含敏感内容。</p>
            <label>指定模块<input v-model="modules" class="field" placeholder="可选，例如 core,api/impl" maxlength="512" /></label>
            <div class="cmd-row">
              <label><input v-model="clean" type="checkbox"/>清理副本</label>
              <label v-if="modules.trim()"><input v-model="make" type="checkbox"/>同时构建依赖模块</label>
              <label v-if="canTest"><input v-model="skip" type="checkbox"/>跳过测试</label>
            </div>
            <label v-if="canTest && !skip">测试筛选<input v-model="tests" class="field" placeholder="可选，例如 OrderTest#save" maxlength="505" /></label>
          </template>
          <p>参数数组</p><code>{{ JSON.stringify(args) }}</code>
          <label>申请说明<textarea v-model="reason" rows="2" class="field" maxlength="2000" required></textarea></label>
          <label>影响范围<textarea v-model="impact" rows="2" class="field" maxlength="2000" required></textarea></label>
          <label>核验方式<textarea v-model="verification" rows="2" class="field" maxlength="2000" required></textarea></label>
          <p>提交只创建待审批任务，不调用模型。批准后才执行这一条命令。</p>
          <p v-if="lock" class="cmd-alert">{{ lock }}</p>
          <footer><button class="btn primary" :disabled="!!lock || loading">{{ busy ? '正在提交…' : '提交审批' }}</button></footer>
        </fieldset>
      </form>
      <template v-else-if="panel === '执行记录'">
        <form class="cmd-row" @submit.prevent="taskFilter = selectedTask.trim(); list(1)">
          <input v-model="selectedTask" class="field" aria-label="按任务 ID 筛选" placeholder="按任务 ID 筛选（可选）" />
          <button class="btn" :disabled="loading">查询</button>
        </form>
        <p v-if="records && !records.total">该助手在此项目下暂无匹配的执行记录。</p>
        <button v-for="row in records?.items" :key="row.id" class="cmd-entry" @click="emit('execution', agentId, row.id)">
          <div><strong>{{ row.program }} · {{ row.operation }}</strong><p>{{ taskTime(row.createdAt) }} · {{ row.taskId }}</p></div>
          <span class="cmd-status">{{ executionLabels[row.status] }}</span><ChevronRight :size="15"/>
        </button>
        <footer v-if="records && records.total > records.pageSize">
          <button class="btn" :disabled="page <= 1 || loading" @click="list(page - 1)">上一页</button>
          {{ page }} / {{ Math.ceil(records.total / records.pageSize) }}
          <button class="btn" :disabled="page * records.pageSize >= records.total || loading" @click="list(page + 1)">下一页</button>
        </footer>
      </template>
      <template v-else-if="panel === 'Git 快照'">
        <p>仅展示该助手最近一次成功的 Git 状态。快照可能早于当前改动，也可能省略未跟踪的新目录。刷新不会运行命令。</p>
        <template v-if="snapshot">
          <p>快照时间　{{ snapshot.finishedAt ? taskTime(snapshot.finishedAt) : '未记录' }}</p>
          <button class="btn primary" @click="emit('execution', agentId, snapshot.id)">查看快照日志</button>
        </template>
      </template>
    </div>
  </dialog>
</template>
