import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { api } from './api'
import { refreshApprovals, refreshOperations, store } from './store'

export interface Capabilities {
  git: boolean
  maven: boolean
  mavenOnline: boolean
  approvalRequired: boolean
  maxFiles: number
  maxChangeBytes: number
}

export const phases = ['validate', 'compile', 'test', 'package', 'verify']
const gitReads = ['git --version', 'git ls-files --cached', 'git ls-files', 'git status --short', 'git status',
  'git branch --show-current', 'git diff', 'git diff --stat', 'git diff --cached', 'git log -10']
export const gitWrites = ['git add', 'git restore --staged', 'git commit -m']
export function templates(caps: Capabilities) {
  return [
    ...(caps.git ? [...gitReads, ...gitWrites] : []),
    ...(caps.maven ? ['mvn --version', ...phases.map(phase => 'mvn ' + phase)] : []),
    'java --version',
  ]
}

const fixed = ['java --version', ...gitReads, 'mvn -v', 'mvn --version'].map(value => value.split(' '))
function mavenAllowed(args: string[]) {
  if (args.length > 7 || args.some(arg => arg.length > 512)) return false
  let goal = ''
  const flags = new Set<string>()
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]
    if (phases.includes(arg)) {
      if (goal) return false
      goal = arg
      continue
    }
    const flag = arg.split('=')[0]
    if (flags.has(flag)) return false
    if (arg === '-pl') {
      if (!args[++i]?.split(',').every(path => path.split('/').every(s => /^[a-z0-9_][a-z0-9_.-]*$/i.test(s)))) return false
    } else if (arg === 'clean') {
      if (goal) return false
    } else if (!['-am', '-DskipTests', '-DskipTests=true'].includes(arg) &&
        !/^-Dtest=[a-zA-Z_$][\w$]*(\.[a-zA-Z_$][\w$]*)*(#[a-zA-Z_$][\w$]*)?$/.test(arg)) return false
    flags.add(flag)
  }
  return !!goal && (!flags.has('-am') || flags.has('-pl')) &&
    !(flags.has('-Dtest') && flags.has('-DskipTests')) &&
    (!['compile', 'validate'].includes(goal) || !(flags.has('-Dtest') || flags.has('-DskipTests')))
}

// 审批以参数数组逐项匹配。不能把显示文字或模型回复还原成可执行命令。
export function allowedCommand(args: string[]) {
  if (!Array.isArray(args) || args.length < 2 || args.length > 32 ||
    args.some(arg => typeof arg !== 'string' || !arg.trim() || arg.length > 1024)) return false
  if (fixed.some(parts => parts.length === args.length && parts.every((part, i) => part === args[i]))) return true
  if (args[0] === 'mvn') return mavenAllowed(args)
  if (args[0] !== 'git') return false
  if (args[1] === 'commit') return args.length === 4 && args[2] === '-m' && args[3].length <= 300 && !args[3].startsWith('-')
  const start = args[1] === 'add' ? 2 : args[1] === 'restore' && args[2] === '--staged' ? 3 : 0
  if (!start || args.length <= start || args.length > start + 20) return false
  const paths = args.slice(start)
  if (new Set(paths.map(path => path.toLowerCase())).size !== paths.length) return false
  return paths.every(path => !/[:*?\\[\]\r\n]/.test(path) && !path.startsWith('-') &&
    path.split('/').every(part => !!part && part === part.trim() && !part.endsWith('.') && part.toLowerCase() !== '.git'))
}

export interface Execution {
  id: string
  projectId: string
  taskId: string
  approvalId: string
  program: string
  operation: string
  status: keyof typeof executionLabels
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  exitCode: number | null
  errorCode: string | null
  truncated: boolean
}

export const executionLabels = {
  QUEUED: '排队中', RUNNING: '执行中', CANCELLING: '正在取消', SUCCEEDED: '执行成功',
  CANCELLED: '已取消', FAILED: '执行失败', TIMED_OUT: '执行超时', PENDING_REVIEW: '待人工核对',
}
export function executionPath(id: string) {
  return '/api/command-executions/' + encodeURIComponent(id)
}

export interface ExecutionPage { items: Execution[], total: number, page: number, pageSize: number }
export function executions(agentId: string, projectId: string, taskId: string, page: number) {
  const query = new URLSearchParams({ projectId, page: String(page), pageSize: '20' })
  if (taskId) query.set('taskId', taskId)
  return api<ExecutionPage>('/api/command-executions?' + query, { agentId })
}

export interface LogChunk { text: string, nextCursor: number, hasMore: boolean, truncated: boolean }
export function readLog(agentId: string, id: string, cursor: number) {
  return readLogPage(agentId, executionPath(id), cursor)
}

export async function readLogPage(agentId: string, path: string, cursor: number) {
  const chunk = await api<LogChunk>(path + '/logs?cursor=' + cursor + '&limit=65536', { agentId })
  // 游标是后端给出的 UTF-8 字节位置。用 JS 字符数累加会从中文字符中间截断。
  if (!Number.isSafeInteger(chunk.nextCursor) || chunk.nextCursor < cursor ||
      (chunk.nextCursor === cursor && (chunk.hasMore || chunk.text))) throw new Error('执行日志游标异常，已保留原位置。')
  return chunk
}

// 项目命令和技能脚本复用日志游标与取消流程。详情请求由各自的资源校验归属。
export function useExecution<T extends Pick<Execution, 'status'>>(
  agentId: string, path: string, read: (cancel: boolean) => Promise<T>,
  isMissing?: (cause: unknown) => boolean,
) {
  const log = useTemplateRef<HTMLElement>('log')
  const item = shallowRef<T>()
  const content = ref('')
  const error = ref('')
  const decision = ref('')
  const confirm = ref(false)
  const sending = ref(false)
  const clipped = ref(false)
  const missing = ref(false)
  const loading = ref(false)
  const canCancel = computed(() => ['QUEUED', 'RUNNING'].includes(item.value?.status || ''))
  const running = computed(() => canCancel.value || item.value?.status === 'CANCELLING')
  let cursor = 0
  let disposed = false
  let timer: ReturnType<typeof setTimeout>
  let dirty = false

  // 同一执行串行补读。事件只标记需要重查，终态到达后也要读取最后一页。
  async function sync() {
    if (disposed) return
    dirty = true
    if (loading.value) return
    clearTimeout(timer)
    loading.value = true
    try {
      do {
        dirty = false
        // 只有执行详情确认失效才停止轮询，日志或单份输出缺失不能否定整次执行。
        const current = await read(false).catch(cause => {
          if (isMissing?.(cause)) {
            missing.value = true
            item.value = undefined
            confirm.value = false
            decision.value = ''
          }
          throw cause
        })
        if (disposed) return
        missing.value = false
        const wasRunning = running.value
        item.value = current
        if (!canCancel.value) confirm.value = false
        if (wasRunning && !running.value) {
          refreshOperations()
          refreshApprovals()
          store.revision++
        }
        do {
          const chunk = await readLogPage(agentId, path, cursor)
          if (disposed) return
          const box = log.value
          const atEnd = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 36
          content.value += chunk.text
          clipped.value ||= chunk.truncated
          await nextTick()
          cursor = chunk.nextCursor
          if (atEnd && log.value) log.value.scrollTop = log.value.scrollHeight
          if (!chunk.hasMore) break
        } while (!disposed)
        error.value = ''
      } while (dirty && !disposed)
    } catch (cause) {
      error.value = (cause as Error).message
    } finally {
      loading.value = false
      if (!disposed && running.value) timer = setTimeout(sync, 3000)
    }
  }

  async function cancel() {
    if (!canCancel.value || sending.value || !confirm.value) return
    sending.value = true
    confirm.value = false
    try {
      await read(true)
      decision.value = '已提交取消请求，请以最终状态为准。'
      refreshOperations()
    } catch (cause) {
      decision.value = (cause as Error).message + ' 请先核对执行状态，系统不会自动重发。'
    } finally {
      await sync()
      sending.value = false
    }
  }

  onMounted(sync)
  onBeforeUnmount(() => { disposed = true; clearTimeout(timer) })
  watch(() => store.operationRevision, () => { if (!missing.value) void sync() })
  return { item, content, error, missing, decision, confirm, sending, clipped, loading, canCancel, running, sync, cancel }
}
