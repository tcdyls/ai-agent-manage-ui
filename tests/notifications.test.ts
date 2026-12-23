import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { origin } from '../src/api'
import {
  fetchNotifications, getSettings, markAllRead, markRead, notificationTarget,
  saveSettings, type Notice, type NotificationSettings,
} from '../src/notifications'

const request = vi.fn<typeof fetch>()
const response = (body: unknown) => new Response(JSON.stringify(body))
const notice: Notice = {
  id: '9007199254740993', agentId: 'writer', conversationId: 'c1', taskId: 't1',
  approvalId: 'original', artifactId: 'file', type: 'TASK_COMPLETED', title: '已完成',
  content: '已保存', createdAt: 1, desktopStatus: 'SUBMITTED', read: false, readAt: null,
}
const defaults: NotificationSettings = {
  desktopEnabled: false, taskCompleted: true, taskFailed: true, taskInterrupted: false,
  approvalRequired: true, reviewRequired: true, authRequired: true,
}

describe('监控和交接消息定位', () => {
  const linked = { ...notice, agentId: 'receiver', eventId: 'event-2', ruleId: 'rule-1', adviceId: 'advice', handoffId: 'handoff' }
  it.each(['MONITOR_WARNING', 'MONITOR_CRITICAL', 'MONITOR_RECOVERED', 'MONITOR_STALE'] as const)(
    '%s 定位当时的事件，缺少事件 ID 时回到同角色的规则', type => {
      expect(notificationTarget({ ...linked, type })).toEqual({ kind: 'event', agentId: 'receiver', id: 'event-2' })
      expect(notificationTarget({ ...linked, type, eventId: null })).toEqual({ kind: 'rule', agentId: 'receiver', id: 'rule-1' })
    })
  it.each(['ADVICE_READY', 'ADVICE_FAILED'] as const)('%s 优先读取独立建议状态', type => {
    expect(notificationTarget({ ...linked, type })).toEqual({ kind: 'advice', agentId: 'receiver', id: 'advice' })
    expect(notificationTarget({ ...linked, type, adviceId: null })).toBeNull()
  })
  it('交接使用接收方身份，后续完成通知仍可打开目标任务', () => {
    expect(notificationTarget({ ...linked, type: 'HANDOFF_CREATED' })).toEqual({ kind: 'handoff', agentId: 'receiver', id: 'handoff' })
    expect(notificationTarget({ ...linked, type: 'HANDOFF_CREATED', agentId: null })).toBeNull()
    expect(notificationTarget(linked)).toMatchObject({ kind: 'task', taskId: 't1' })
  })
})

beforeEach(() => {
  vi.stubGlobal('fetch', request)
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  request.mockReset()
})

describe('通知列表与统计', () => {
  it('只在列表传已读筛选和分页，桌面已提交仍然可以是未读', async () => {
    request.mockResolvedValueOnce(response({ items: [notice], total: 21, page: 2, pageSize: 20 }))
      .mockResolvedValueOnce(response({ total: 32, unread: 21, read: 11 }))
    const data = await fetchNotifications({ agentId: 'writer', type: 'TASK_COMPLETED', read: 'false' }, 2, 20)
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      origin + '/api/notifications?agentId=writer&type=TASK_COMPLETED&read=false&page=2&pageSize=20',
      origin + '/api/notifications/statistics?agentId=writer&type=TASK_COMPLETED',
    ])
    expect(data.result.items[0]).toMatchObject({ read: false, desktopStatus: 'SUBMITTED' })
    expect(data.stats.unread).toBe(21)
    for (const [, init] of request.mock.calls) expect(init?.headers).toEqual({})
  })

  it('全部消息省略可选筛选，统计总数不依赖本页条数', async () => {
    request.mockResolvedValueOnce(response({ items: [], total: 0, page: 1, pageSize: 20 }))
      .mockResolvedValueOnce(response({ total: 0, unread: 0, read: 0 }))
    await fetchNotifications({ agentId: '', type: '', read: '' }, 1, 20)
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      origin + '/api/notifications?page=1&pageSize=20',
      origin + '/api/notifications/statistics',
    ])
  })

  it('单条使用通知 ID，全部已读不带筛选项，均不带角色头和正文', async () => {
    const read = { ...notice, read: true, readAt: 10 }
    request.mockResolvedValueOnce(response(read)).mockResolvedValueOnce(response({ updated: 5 }))
    expect(await markRead(notice.id)).toEqual(read)
    expect(await markAllRead()).toEqual({ updated: 5 })
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      origin + '/api/notifications/9007199254740993/read', origin + '/api/notifications/read-all',
    ])
    for (const [, init] of request.mock.calls) {
      expect(init).toMatchObject({ method: 'POST', headers: {}, body: undefined })
    }
  })
})

describe('按通知归属定位资源', () => {
  it('历史审批只定位到原始版本，完成通知优先跳转对应任务', () => {
    expect(notificationTarget({ ...notice, type: 'APPROVAL_REQUIRED' })).toEqual({
      kind: 'approval', agentId: 'writer', approvalId: 'original', taskId: 't1',
    })
    expect(notificationTarget(notice)).toEqual({
      kind: 'task', agentId: 'writer', conversationId: 'c1', taskId: 't1',
    })
  })

  it('账号提醒可没有任何资源 ID，任务缺少所属助手时不猜测当前助手', () => {
    const empty = { ...notice, agentId: null, conversationId: null, taskId: null, approvalId: null, artifactId: null }
    expect(notificationTarget({ ...empty, type: 'AUTH_REQUIRED' })).toEqual({ kind: 'account' })
    expect(notificationTarget({ ...empty, type: 'USAGE_LIMIT' })).toEqual({ kind: 'account' })
    expect(notificationTarget({ ...notice, agentId: null })).toBeNull()
    expect(notificationTarget({ ...notice, conversationId: null, type: 'REVIEW_REQUIRED' })).toEqual({
      kind: 'task', agentId: 'writer', taskId: 't1', conversationId: '',
    })
  })
})

describe('Windows 桌面提醒', () => {
  it('读取后全量提交七个布尔设置，保留 false，不透传额外字段', async () => {
    const updated = { ...defaults, desktopEnabled: true, reviewRequired: false }
    request.mockResolvedValueOnce(response({ ...defaults, extra: 'ignore' })).mockResolvedValueOnce(response(updated))
    expect(await getSettings()).toEqual(defaults)
    const values = { ...updated, extra: 'ignore' }
    expect(await saveSettings(values)).toEqual(updated)
    expect(request).toHaveBeenNthCalledWith(1, origin + '/api/notification-settings', expect.objectContaining({
      method: 'GET', headers: {}, body: undefined,
    }))
    expect(request).toHaveBeenNthCalledWith(2, origin + '/api/notification-settings', expect.objectContaining({
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(updated),
    }))
  })

  it('缺少字段或含 null 时停止保存，不猜测默认设置', async () => {
    request.mockResolvedValueOnce(response({ desktopEnabled: true }))
    await expect(getSettings()).rejects.toThrow('设置不完整')
    await expect(saveSettings({ ...defaults, authRequired: null } as unknown as NotificationSettings))
      .rejects.toThrow('设置不完整')
    expect(request).toHaveBeenCalledTimes(1)
  })
})
