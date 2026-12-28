import { describe, expect, it } from 'vitest'
import { duration, taskActions, taskLanes, taskOutput, taskQuery, taskStatusText, type TaskFilters } from '../src/tasks'
import type { TaskStatus, TaskSummary } from '../src/types'

describe('任务看板筛选', () => {
  const empty: TaskFilters = {
    agentId: '', conversationId: '', keyword: '', status: [], startDate: '', endDate: '',
  }

  it('项目操作执行与平台文件保存使用不同的提示', () => {
    expect(taskStatusText({ status: 'SAVING', projectId: 'p', deliveryType: 'TEXT' })).toBe('执行中')
    expect(taskStatusText({ status: 'SAVING', projectId: 'p', deliveryType: 'TEXT_FILE' })).toBe('保存中')
    expect(taskStatusText({ status: 'WAITING_APPROVAL', projectId: 'p', deliveryType: 'TEXT' })).toBe('待审批')
  })

  it('无条件时不传空枚举或分页字段', () => {
    expect(taskQuery(empty).size).toBe(0)
  })

  it('原样保留关键词、角色和会话，并重复传递 status 参数', () => {
    const query = taskQuery({
      ...empty, agentId: 'writer', conversationId: '00042', keyword: 'Q1 %_&+',
      status: ['RUNNING', 'INTERRUPTING'],
    })
    expect([...new URLSearchParams(query.toString())]).toEqual([
      ['agentId', 'writer'], ['conversationId', '00042'], ['status', 'RUNNING'],
      ['status', 'INTERRUPTING'], ['keyword', 'Q1 %_&+'],
    ])
  })

  it('整天查询用本地零点及次日零点，正确处理跨年', () => {
    const query = taskQuery({ ...empty, startDate: '2026-12-31', endDate: '2026-12-31' })
    expect(Number(query.get('startTime'))).toBe(new Date(2026, 11, 31).getTime())
    expect(Number(query.get('endTime'))).toBe(new Date(2027, 0, 1).getTime())
  })
})

function summary(status: TaskStatus): TaskSummary {
  return {
    taskId: status, status, agentId: 'writer', agentName: '写作', conversationId: '1',
    conversationTitle: '测试', goal: '目标', progress: '', createdAt: 1, queuedAt: 1,
    startedAt: null, finishedAt: null, queueReason: null, agentQueuePosition: null,
    durationMs: null, waitingDurationMs: 0, errorCode: null,
  }
}

it('看板使用全量状态计数，卡片按本页原有顺序分类', () => {
  const page = [summary('QUEUED'), summary('PENDING_REVIEW'), summary('INTERRUPTING'), summary('FAILED')]
  const lanes = taskLanes(page, {
    total: 28, queued: 3, running: 1, interrupting: 1, pendingReview: 2, completed: 18,
    cancelled: 1, interrupted: 1, failed: 1,
  })
  expect(lanes.map(l => l.count)).toEqual([5, 2, 21])
  expect(lanes.map(l => l.items.map(item => item.taskId))).toEqual([
    ['QUEUED', 'INTERRUPTING'], ['PENDING_REVIEW'], ['FAILED'],
  ])
})

describe('按任务详情限制操作', () => {
  const running = { status: 'RUNNING', turnId: 'turn-1', restartPaused: false } as const

  it('仅已获得活动轮次的执行中任务才能追加或停止', () => {
    expect(taskActions(running, true)).toMatchObject({ steer: true, interrupt: true })
    expect(taskActions({ ...running, turnId: null }, true)).toMatchObject({ steer: false, interrupt: false })
    expect(taskActions({ ...running, status: 'INTERRUPTING' }, true)).toMatchObject({ steer: false, interrupt: false })
  })

  it('只有重启后暂停的排队项才能恢复，全部排队项均可取消', () => {
    const queued = { status: 'QUEUED', turnId: null, restartPaused: false } as const
    expect(taskActions(queued, true)).toMatchObject({ resume: false, interrupt: true, steer: false })
    expect(taskActions({ ...queued, restartPaused: true }, true)).toMatchObject({ resume: true, interrupt: true })
    expect(taskActions({ ...queued, restartPaused: true }, false).resume).toBe(false)
  })

  it('核对需要可写状态，P2 审批不等于人工核对', () => {
    const review = { ...running, status: 'PENDING_REVIEW' } as const
    expect(taskActions(review, true)).toMatchObject({ review: true, steer: false, interrupt: false })
    expect(taskActions(review, false)).toMatchObject({ review: false, progress: false })
    expect(taskActions({ ...review, status: 'COMPLETED' }, true).review).toBe(false)
    for (const status of ['WAITING_APPROVAL', 'SAVING'] as const) {
      expect(Object.values(taskActions({ ...review, status }, true))).not.toContain(true)
    }
  })
})

it('只接受相同前缀的实时输出，终态结果不重复拼接', () => {
  expect(taskOutput('RUNNING', '雨停', '雨停以后')).toBe('雨停以后')
  expect(taskOutput('INTERRUPTING', '雨停以后', '以后')).toBe('雨停以后')
  expect(taskOutput('COMPLETED', '雨停以后', '雨停以后。')).toBe('雨停以后')
})

it('未启动任务的执行时长与零耗时有区别', () => {
  expect(duration(null)).toBe('—')
  expect(duration(0)).toBe('0 毫秒')
  expect(duration(63_000)).toBe('1 分 3 秒')
})
