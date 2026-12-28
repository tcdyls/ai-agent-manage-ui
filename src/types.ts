export type AuthStatus = 'NOT_LOGGED_IN' | 'PLAN_DENIED' | 'UNVERIFIED' | 'READY' | 'AUTH_EXPIRED' | 'USAGE_LIMIT'
export interface Auth {
  status: AuthStatus
  loggedIn: boolean
  planAuthorized: boolean
  modelVerified: boolean
}

interface Entity {
  id: string
  createdAt: number
  updatedAt: number
}

export interface Agent extends Entity {
  name: string
  description: string
  prompt: string
  enabled: boolean
  status: string
}

export interface Conversation extends Entity {
  agentId: string
  projectId?: string | null
  projectName?: string | null
  title: string
  threadId: string | null
  archived: boolean
  archivedAt: number | null
  lastTaskId: string | null
  lastTaskStatus: TaskStatus | null
}

export interface Message {
  id: string
  conversationId: string
  taskId: string
  role: 'USER' | 'ASSISTANT'
  content: string
  createdAt: number
}

export type TaskStatus = 'QUEUED' | 'RUNNING' | 'INTERRUPTING' | 'COMPLETED' | 'INTERRUPTED'
  | 'CANCELLED' | 'FAILED' | 'PENDING_REVIEW' | 'WAITING_APPROVAL' | 'SAVING'

export type DeliveryType = 'TEXT' | 'TEXT_FILE' | 'MARKDOWN_FILE'
export interface Delivery {
  deliveryType: DeliveryType
  fileName: string
}
export interface Operation {
  id: string
  taskId: string
  approvalId: string
  action: string
  result: string
  createdAt: number
}

// 关联详情的角色取自任务或通知，不依赖当前侧栏的选中项。
export type ResourceLink = { kind: 'event' | 'rule' | 'advice' | 'handoff', agentId: string, id: string }
export type TaskLink = ResourceLink | { kind: 'create' | 'continue', task: Task }
  | { kind: 'skillExecution', agentId: string, id: string }
  | { kind: 'skill', scope: 'PUBLIC' | 'PRIVATE', agentId: string, id: string, version: number }
  | { kind: 'related' | 'experience' | 'execution', agentId: string, id: string }
  | { kind: 'continuations', agentId: string, id: string, continuationId?: string }

interface TaskBase {
  // 历史任务可能没有快照，不能从当前会话设置倒推。
  projectId?: string | null
  projectName?: string | null
  model?: string | null
  reasoningEffort?: string | null
  modelSource?: string | null
  reasoningEffortSource?: string | null
  sourceType?: 'USER' | 'MONITOR' | 'HANDOFF'
  sourceId?: string | null
  deliveryType?: DeliveryType
  fileName?: string | null
  modelFinishedAt?: number | null
  agentId: string
  conversationId: string
  goal: string
  progress: string
  status: TaskStatus
  errorCode: string | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
}
interface Timing {
  queuedAt: number
  queueReason: string | null
  agentQueuePosition: number | null
  waitingDurationMs: number
  durationMs: number | null
}

export interface Task extends TaskBase, Partial<Timing> {
  // 详情才包含关联 ID，不能从任务事件推断审批版本。
  approvalId?: string | null
  artifactId?: string | null
  id: string
  turnId: string | null
  restartPaused: boolean
  reviewedAt: number | null
  reviewResult: 'COMPLETED' | 'INTERRUPTED' | null
}

export interface TaskSummary extends TaskBase, Timing {
  taskId: string
  agentName: string
  conversationTitle: string
}
export interface TaskPage {
  items: TaskSummary[]
  total: number
  page: number
  pageSize: number
}

export interface TaskResult {
  approvalId?: string | null
  artifactId?: string | null
  operations?: Operation[]
  task: Task
  agentName: string
  conversationTitle: string
  additionalInputs: string[]
  output: string
  durationMs: number | null
}
