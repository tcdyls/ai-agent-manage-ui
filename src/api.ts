// 只允许连接本机实例，避免把角色提示词和对话发往外部主机。
const port = Number(import.meta.env.VITE_API_PORT || 17860)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('VITE_API_PORT 配置错误')
export const origin = 'http://127.0.0.1:' + port

interface FailureDetails {
  field?: string, path?: string, line?: number, cleanupId?: string, skillId?: string
  actualRevision?: number, expectedRevision?: number, actual?: number, limit?: number
  reason?: string
}
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, cause?: unknown,
    readonly details: FailureDetails = {}) {
    super(message, { cause })
    this.name = 'ApiError'
  }
}
interface Options {
  method?: string
  body?: unknown
  agentId?: string
  token?: string
  skillReview?: boolean
}

// 不自动重试写请求，防止不确定的提交变成两次模型调用。
async function request<T>(path: string, options: Options, binary: boolean | 'skill'): Promise<T> {
  const { method = 'GET', body, agentId, token } = options
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (agentId) headers['X-Agent-Id'] = agentId
  if (token) headers['X-Deletion-Token'] = token
  if (options.skillReview) headers['X-Skill-Review'] = '1'
  const endpoint = path.split('?')[0]
  try {
    const response = await fetch(origin + path, {
      method, headers, body: JSON.stringify(body), credentials: 'omit', redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(path === '/api/auth/verify' || path === '/api/models/verify' ? 180000 : 30000)
    })
    if (!response.ok || (binary && response.status !== 200)) {
      const failure = await response.json().catch(() => null)
      const { field, path: file, line, cleanupId, skillId, expectedRevision, actualRevision, limit, actual } = failure ?? {}
      // 审批过期原因只接收错误码，防止将原目录、脚本正文或底层异常带入界面。
      const reason = failure?.code === 'SKILL_APPROVAL_STALE' && typeof failure.reason === 'string' &&
        /^SKILL_[A-Z_]{1,64}$/.test(failure.reason) ? failure.reason : undefined
      throw new ApiError(failure?.message || '请求失败 HTTP ' + response.status, response.status, failure?.code || 'HTTP_ERROR',
        undefined, { field, path: file, line, cleanupId, skillId, expectedRevision, actualRevision, limit, actual, reason })
    }
    const type = response.headers.get('content-type')?.split(';')[0]
    if ((binary === true && type !== 'application/octet-stream') ||
      (binary === 'skill' && (!type || type === 'text/html' || type === 'application/problem+json'))) {
      throw new ApiError('未收到有效附件，请重新核对文件状态', response.status, 'INVALID_ATTACHMENT')
    }
    const result = response.status === 204 ? undefined : binary ? await response.blob() : await response.json()
    // 仅记录业务路径与状态，不打印查询词、正文、令牌或授权 URL。
    if (method !== 'GET' || binary) console.info('[Orbit]', method, endpoint, response.status)
    return result as T
  } catch (cause) {
    const error = cause instanceof ApiError ? cause : new ApiError(
      cause instanceof DOMException && cause.name === 'TimeoutError'
        ? '请求超时，请先刷新确认操作结果' : '无法读取本机服务，请检查后端和允许的前端来源',
      0, 'NETWORK_ERROR', cause)
    // 错误消息和定位详情可能包含本机路径或输入内容，日志只保留业务信息与调用栈。
    console.error('[Orbit]', method, endpoint, error.status, error.code,
      error.stack?.split('\n').filter(line => /^\s+at /.test(line)).join('\n'),
      error.cause instanceof Error ? error.cause.stack?.split('\n').slice(1).join('\n') : '')
    throw error
  }
}

export function api<T>(path: string, options: Options = {}): Promise<T> {
  return request<T>(path, options, false)
}

// 下载本身也会再次核验文件。先检查响应，再创建对象 URL，防止将错误 JSON 当作附件。
export async function download(path: string, agentId: string, fileName: string) {
  const blob = await request<Blob>(path, { agentId }, true)
  saveBlob(blob, fileName)
}

// 技能资源含公共 ZIP、只读源码和冻结包，不能统一强制为角色产物。
export function fileBlob(path: string, agentId?: string) {
  return request<Blob>(path, { agentId }, 'skill')
}

export function saveBlob(blob: Blob, fileName: string) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.download = fileName
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
