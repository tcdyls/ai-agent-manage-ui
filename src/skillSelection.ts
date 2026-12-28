import { reactive } from 'vue'
import { api } from './api'
import type { SkillItem, SkillScope } from './skills'

export interface SkillRef {
  skillId: string
  name: string
  version: number
}
export type SkillChoice = SkillRef & { scope: SkillScope }
export type TaskSkillInput = { mode: 'AUTO' | 'OFF' } |
  { mode: 'EXPLICIT', selectedIds: string[], expected: SkillRef[] }
export interface SkillResolution {
  mode: 'AUTO' | 'EXPLICIT' | 'OFF'
  resolved: (SkillRef & { trigger: 'PICKER' | 'MENTION' | 'BOTH' })[]
  unresolved: { start: number, end: number, name: string, reason: string }[]
  errors: (string | { message?: string, code?: string })[]
}

// 只保留当前窗口的选择快照。切换布局或会话会销毁 Chat，发送锁和核对状态也需跨组件保留。
export interface SkillDraft {
  picked: SkillChoice[]
  mentioned: SkillChoice[]
  off: boolean
  pending: string
  uncertain: boolean
}
const drafts = reactive(new Map<string, SkillDraft>())
export function skillDraft(key: string) {
  if (!drafts.has(key)) drafts.set(key, { picked: [], mentioned: [], off: false, pending: '', uncertain: false })
  return drafts.get(key)!
}
export function forgetSkillDrafts(agentId: string) {
  for (const key of drafts.keys()) if (key.startsWith(agentId + '/')) drafts.delete(key)
}

export function skillChoice(item: SkillItem): SkillChoice {
  return { skillId: item.id, name: item.name, version: item.version, scope: item.scope }
}

export function nameKey(value: string) {
  return value.normalize('NFKC').toLowerCase()
}

export interface Mention { start: number, end: number, name: string }

// 仅用于联想定位、移除标签和保留选择。实际命中由 /resolve 按本次原文确定。
// match.index、selectionStart 和后端偏移均使用 UTF-16，不能改成按码点计数。
export function mentions(input: string) {
  const found: Mention[] = []
  let fence = ''
  let inline = ''
  // /resolve 会将连续的字母和数字整体识别为名称。即使该名称无效，也不能按已知前缀移除部分正文。
  for (const token of input.matchAll(/^ {0,3}(?:`{3,}|~{3,})|`+|\n|\$[\p{L}\p{Nd}_＿－-]*/gmu)) {
    const text = token[0]
    const start = token.index!
    const marker = text.trimStart()
    const lineStart = !start || input[start - 1] === '\n'
    if (fence) {
      if (lineStart && marker.startsWith(fence)) fence = ''
    } else if (marker.startsWith('`') || marker.startsWith('~')) {
      if (lineStart && marker.length >= 3) fence = marker
      else if (inline === marker || !inline) inline = inline ? '' : marker
    } else if (text === '\n') inline = ''
    else if (!inline && (!start || /[\s，。！？、；：（）【】《》〈〉「」『』“”‘’…—～]/u.test(input[start - 1]))) {
      const name = text.slice(1)
      if (!/^\p{Nd}+$/u.test(nameKey(name))) found.push({ start, end: start + text.length, name })
    }
  }
  return found
}

export function removeMention(input: string, name: string) {
  // 同时点选和点名时只展示一个标签。移除它也要删除对应点名，否则下一次解析会重新选中。
  for (const token of mentions(input).reverse()) {
    if (nameKey(token.name) === nameKey(name)) {
      input = input.slice(0, token.start) + input.slice(input[token.end] === ' ' ? token.end + 1 : token.end)
    }
  }
  return input
}

export function resolveSelection(agentId: string, input: string, picked: SkillChoice[]) {
  return api<SkillResolution>('/api/skills/resolve', { method: 'POST', agentId,
    body: { input, selectedIds: picked.map(s => s.skillId), mode: picked.length ? 'EXPLICIT' : 'AUTO' } })
}

// 服务端会重新解析原文，但不能拿新解析结果直接覆盖用户已看到的技能 ID 和提交版号。
export function selectionProblem(result: SkillResolution, draft: SkillDraft, limit: number) {
  const { resolved, unresolved, errors } = result
  if (resolved.length > limit) return '已选 ' + resolved.length + ' 个技能，本次最多使用 ' + limit + ' 个，请移除多余选择。'
  if (errors.length) {
    const first = errors[0]
    const reason = typeof first === 'string' ? first : first.message || first.code
    if (reason === 'SKILL_UNAVAILABLE') return '所选技能已不可用，请移除后重新选择。'
    if (reason === 'SKILL_LIMIT_EXCEEDED') return '超出技能数量限制，请减少选择后重试。'
    return (reason || '技能不可用') + '，请重新选择。'
  }
  for (const skill of [...draft.picked, ...draft.mentioned]) {
    const current = resolved.find(s => s.skillId === skill.skillId)
    if (!current || current.name !== skill.name || current.version !== skill.version) {
      return '「' + skill.name + '」已变化或不可用，请移除后重新选择。'
    }
  }
  if (unresolved.length) return '请修正标红的名称，或按普通文字发送。'
  if (result.mode === 'OFF' || (result.mode === 'EXPLICIT') !== !!resolved.length ||
      new Set(resolved.map(s => s.skillId)).size !== resolved.length ||
      resolved.some(s => !s.skillId || !s.name || !Number.isInteger(s.version) || s.version < 1)) {
    return '技能解析结果异常，请重新核对。'
  }
  return ''
}

export function taskSkills(draft: SkillDraft, result?: SkillResolution): TaskSkillInput {
  if (draft.off) return { mode: 'OFF' }
  if (!result?.resolved.length) return { mode: 'AUTO' }
  return {
    mode: 'EXPLICIT',
    selectedIds: draft.picked.map(s => s.skillId),
    expected: result.resolved.map(({ skillId, name, version }) => ({ skillId, name, version })),
  }
}
