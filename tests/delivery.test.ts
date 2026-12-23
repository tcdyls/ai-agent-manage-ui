import { afterEach, describe, expect, it, vi } from 'vitest'
import { download } from '../src/api'
import { changeDelivery, fileError, taskBody, textDelivery } from '../src/delivery'
import { handleEvent, store } from '../src/store'
import { activeStatus } from '../src/streams'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('文件交付契约', () => {
  it('保留原始纯文本请求，切回文本清空文件名', () => {
    const file = { deliveryType: 'TEXT_FILE', fileName: '第一版.TXT' } as const
    expect(taskBody('保存成文件', textDelivery())).toEqual({ input: '保存成文件' })
    expect(taskBody('生成', file)).toEqual({ input: '生成', ...file })
    expect(changeDelivery(file, 'MARKDOWN_FILE').fileName).toBe('第一版.md')
    expect(changeDelivery(file, 'TEXT')).toEqual(textDelivery())
  })
  it('按 Windows 规则拒绝路径、设备名、控制字符和非法扩展名', () => {
    for (const name of ['', ' CON.txt', 'a.txt ', '.txt', 'con.backup.txt', 'conout$.txt',
      'LPT¹.txt', 'com0.txt', 'Aux .txt', '../f.txt', 'a\\b.txt', 'a|b.txt', 'a\u0000.txt',
      'a\u007f.txt', 'a\ud800.txt', 'test.md', 'a'.repeat(117) + '.txt']) {
      expect(fileError('TEXT_FILE', name), name).toBeTruthy()
    }
    expect(fileError('TEXT_FILE', '校对.一稿.TXT')).toBe('')
    expect(fileError('MARKDOWN_FILE', '文'.repeat(117) + '.MD')).toBe('')
  })
  it('等待审批和保存时停止模型正文轮询', () => {
    expect(activeStatus('WAITING_APPROVAL')).toBe(false)
    expect(activeStatus('SAVING')).toBe(false)
  })
  it('下载请求使用所属角色，冲突响应不生成本地对象 URL', async () => {
    const spy = vi.spyOn(URL, 'createObjectURL')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetcher = vi.fn().mockResolvedValue(new Response('{"code":"ARTIFACT_MODIFIED","message":"文件已变更"}', { status: 409 }))
    vi.stubGlobal('fetch', fetcher)
    await expect(download('/api/artifacts/foo/download', 'owner', '正文.md')).rejects.toMatchObject({ code: 'ARTIFACT_MODIFIED' })
    expect(spy).not.toHaveBeenCalled()
    expect(fetcher.mock.calls[0][1].headers['X-Agent-Id']).toBe('owner')
  })
  it('二进制下载拒绝 HTTP 200 的非附件响应', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ message: '不是文件' })))
    await expect(download('/api/artifacts/a/download', 'writer', '预览.txt')).rejects.toMatchObject({ code: 'INVALID_ATTACHMENT' })
  })
  it('SSE 合并统计刷新，重复通知与已读均不修改待审批数', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn(async (url: string) => Response.json(url.includes('/notifications/') ? { unread: 2 } : { pending: 1 }))
    vi.stubGlobal('fetch', fetcher)
    handleEvent('notification.created', '{"id":"n"}')
    handleEvent('notification.created', '{"id":"n"}')
    handleEvent('notification.count.changed', '{"refresh":true}')
    handleEvent('approval.created', '{"approvalId":"a","agentId":"writer","taskId":"task","version":1}')
    await vi.advanceTimersByTimeAsync(200)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(store.approvalCount).toBe(1)
    expect(store.unreadCount).toBe(2)
    handleEvent('notification.read', '{"all":true}')
    fetcher.mockResolvedValueOnce(Response.json({ unread: 0 }))
    await vi.advanceTimersByTimeAsync(200)
    expect(store.unreadCount).toBe(0)
    expect(store.approvalCount).toBe(1)
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
})
