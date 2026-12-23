// 只允许连接本机实例，避免把角色提示词和对话发往外部主机。
const port = Number(import.meta.env.VITE_API_PORT || 17860)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('VITE_API_PORT 配置错误')
export const origin = 'http://127.0.0.1:' + port

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'ApiError'
  }
}
interface Options {
  method?: string
  body?: unknown
  agentId?: string
  token?: string
}

// 不自动重试写请求，防止不确定的提交变成两次模型调用。
async function request<T>(path: string, options: Options, binary: boolean): Promise<T> {
  const { method = 'GET', body, agentId, token } = options
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (agentId) headers['X-Agent-Id'] = agentId
  if (token) headers['X-Deletion-Token'] = token
  const endpoint = path.split('?')[0]
  try {
    const response = await fetch(origin + path, {
      method, headers, body: JSON.stringify(body), credentials: 'omit', redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(path === '/api/auth/verify' ? 180000 : 30000)
    })
    if (!response.ok || (binary && response.status !== 200)) {
      const failure = await response.json().catch(() => null)
      throw new ApiError(failure?.message || '请求失败 HTTP ' + response.status, response.status, failure?.code || 'HTTP_ERROR')
    }
    if (binary && response.headers.get('content-type')?.split(';')[0] !== 'application/octet-stream') {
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
    console.error('[Orbit]', method, endpoint, error)
    throw error
  }
}

export function api<T>(path: string, options: Options = {}): Promise<T> {
  return request<T>(path, options, false)
}

// 下载本身也会再次核验文件。先检查响应，再创建对象 URL，防止将错误 JSON 当作附件。
export async function download(path: string, agentId: string, fileName: string) {
  const blob = await request<Blob>(path, { agentId }, true)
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
