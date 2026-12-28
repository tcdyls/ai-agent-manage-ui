<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Puzzle, Search, X } from 'lucide-vue-next'
import { effectiveSkills } from './skillApi'
import { reasons, type Page, type SkillItem } from './skills'
import { skillRevisionFor, store } from './store'
import {
  mentions, nameKey, removeMention, resolveSelection, selectionProblem, skillChoice, taskSkills,
  type Mention, type SkillChoice, type SkillDraft, type TaskSkillInput, type SkillResolution,
} from './skillSelection'

const props = defineProps<{ agentId: string, selection: SkillDraft, editor?: HTMLTextAreaElement }>()
const input = defineModel<string>({ required: true })
const emit = defineEmits<{ manage: [] }>()
const draft = props.selection
const limit = computed(() => store.skillCapabilities?.limits.maxSelected ?? 0)
const root = ref<HTMLElement>()
const menu = ref<HTMLElement>()
const search = ref<HTMLInputElement>()
const opened = ref(false)
const query = ref('')
const completing = shallowRef<Mention>()
const page = ref(1)
const list = shallowRef<Page<SkillItem>>()
const initial = shallowRef<Page<SkillItem>>()
const active = ref(0)
const busy = ref(false)
const error = ref('')
const warning = ref('')
const noticeKey = 'orbit.skills.contextNotice.v1'
const showNotice = ref(true)
function dismissNotice() {
  showNotice.value = false
  // 仅记住提示已读，存储受限时仍可正常选择技能。
  try { localStorage.setItem(noticeKey, '1') } catch { /* 本次关闭 */ }
}
const unknown = shallowRef<SkillResolution['unresolved']>([])
// 联想已有候选时，尚未输入完整的当前词先不报错。点发送或移出该词后立即显示真实结果。
const unresolved = computed(() => unknown.value.filter(item =>
  !completing.value || !list.value?.items.length || item.start !== completing.value.start))
const tags = computed(() => [...draft.picked, ...draft.mentioned.filter(s => !picked(s.skillId))])
const picked = (id: string) => draft.picked.some(s => s.skillId === id)
const hasMore = computed(() => list.value && page.value * list.value.pageSize < list.value.total)
const source = { PUBLIC: '公共', PRIVATE: '专属' }
let lookup = 0
let check = 0
let searchTimer: ReturnType<typeof setTimeout>
let resolveTimer: ReturnType<typeof setTimeout>

function close() {
  opened.value = false
  completing.value = undefined
}

function show(text = '', mention?: Mention) {
  query.value = text
  completing.value = mention
  page.value = 1
  opened.value = true
  if (!mention) nextTick(() => search.value?.focus())
}

function setMode(off: boolean) {
  if (!off && draft.mentioned.length) {
    input.value = draft.mentioned.reduce((text, skill) => removeMention(text, skill.name), input.value)
  }
  draft.picked = []
  draft.mentioned = []
  draft.off = off
  close()
  props.editor?.focus()
}

async function load() {
  const request = ++lookup
  const text = query.value.trim()
  const first = !text && page.value === 1
  busy.value = true
  error.value = ''
  try {
    const result = first && initial.value || await effectiveSkills(props.agentId, 'EFFECTIVE', text, page.value)
    if (request !== lookup) return
    if (first) initial.value = result
    list.value = result
    active.value = 0
  } catch (cause) {
    if (request === lookup) error.value = (cause as Error).message
  } finally {
    if (request === lookup) busy.value = false
  }
}

watch([opened, query, page, () => skillRevisionFor(props.agentId)], ([, , , revision], previous) => {
  lookup++
  clearTimeout(searchTimer)
  list.value = undefined
  if (revision !== previous[3]) initial.value = undefined
  if (!opened.value) {
    if (!initial.value && !query.value && page.value === 1) void load()
    return
  }
  busy.value = true
  searchTimer = setTimeout(load, query.value ? 160 : 0)
}, { immediate: true })

function forget(item: SkillChoice) {
  if (draft.mentioned.some(s => s.skillId === item.skillId)) input.value = removeMention(input.value, item.name)
  draft.picked = draft.picked.filter(s => s.skillId !== item.skillId)
  draft.mentioned = draft.mentioned.filter(s => s.skillId !== item.skillId)
}

function choose(item: SkillItem) {
  if (draft.pending || busy.value) return
  const token = completing.value
  const existing = tags.value.find(s => s.skillId === item.id)
  if (!token && existing) {
    error.value = ''
    return forget(existing)
  }
  if (!existing && tags.value.length >= limit.value) {
    error.value = '本次最多使用 ' + limit.value + ' 个技能。'
    return
  }
  if (token) {
    if (/^\d+$/.test(nameKey(item.name))) {
      error.value = '纯数字名称不会触发点名，请用「选择技能」手动添加。'
      return
    }
    const prefix = input.value.slice(0, token.start) + '$' + item.name + ' '
    const next = prefix + input.value.slice(token.end).replace(/^ /, '')
    if (next.length > 32000) {
      error.value = '插入后将超过输入长度上限，请缩短内容。'
      return
    }
    input.value = next
    draft.mentioned = [...draft.mentioned.filter(s => s.skillId !== item.id), skillChoice(item)]
    close()
    nextTick(() => {
      props.editor?.focus()
      props.editor?.setSelectionRange(prefix.length, prefix.length)
    })
  } else {
    draft.off = false
    draft.picked = [...draft.picked, skillChoice(item)]
  }
  error.value = ''
}

function suggest(event: Event) {
  const area = props.editor
  if (!area || draft.off || draft.pending || (event as InputEvent).isComposing) return
  const caret = area.selectionStart
  const token = area.selectionEnd === caret && mentions(area.value).find(s => s.start < caret && s.end >= caret)
  if (token) show(area.value.slice(token.start + 1, caret), token)
  else if (completing.value) close()
}

// 输入法上屏时不拦截回车，也不把联想选择当成发送。
function onKey(event: KeyboardEvent) {
  if (!opened.value || event.isComposing || event.keyCode === 229 || event.shiftKey) return false
  const rows = list.value?.items ?? []
  if (event.key === 'Escape') close()
  else if (event.key === 'Enter') {
    if (rows[active.value]) choose(rows[active.value])
    else if (!busy.value && completing.value) close()
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    if (rows.length) {
      active.value = (active.value + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
      nextTick(() => menu.value?.querySelector('.highlight')?.scrollIntoView({ block: 'nearest' }))
    }
  } else return false
  event.preventDefault()
  event.stopPropagation()
  return true
}

function outside(event: Event) {
  if (!opened.value || root.value?.contains(event.target as Node)) return
  if (completing.value && props.editor === event.target) return
  close()
}

// resolve 只提供 ID、名称和版本。粘贴点名时用所属角色的生效清单补齐来源，不能根据同名项猜测。
async function identify(skill: SkillResolution['resolved'][number], request: number) {
  const known = tags.value.find(s => s.skillId === skill.skillId)
  if (known) return known
  const cached = initial.value?.items.find(row => row.id === skill.skillId)
  if (cached?.version === skill.version && cached.name === skill.name) return skillChoice(cached)
  for (let index = 1; ; index++) {
    const result = await effectiveSkills(props.agentId, 'EFFECTIVE', skill.name, index)
    if (request !== check) return
    const item = result.items.find(row => row.id === skill.skillId)
    if (item && item.version === skill.version && item.name === skill.name) return skillChoice(item)
    if (item || !result.items.length || index * result.pageSize >= result.total) {
      throw new Error('「' + skill.name + '」的生效版本已变化，请重新选择。')
    }
  }
}

async function verify(): Promise<TaskSkillInput | undefined> {
  const request = ++check
  clearTimeout(resolveTimer)
  warning.value = ''
  unknown.value = []
  if (draft.off || (!draft.picked.length && !draft.mentioned.length && !input.value.includes('$'))) return taskSkills(draft)
  try {
    const result = await resolveSelection(props.agentId, input.value, draft.picked)
    if (request !== check) return
    const problem = selectionProblem(result, draft, limit.value)
    unknown.value = result.unresolved
    if (!problem || (result.unresolved.length && result.resolved.length &&
        !selectionProblem({ ...result, unresolved: [] }, draft, limit.value))) {
      const named = result.resolved.filter(s => s.trigger !== 'PICKER')
      const matches = await Promise.all(named.map(s => identify(s, request)))
      if (request !== check) return
      draft.mentioned = matches.filter((s): s is SkillChoice => !!s)
    }
    warning.value = result.unresolved.length && !result.errors.length ? '' : problem
    if (warning.value) initial.value = undefined
    if (!problem) return taskSkills(draft, result)
  } catch (cause) {
    if (request === check) warning.value = (cause as Error).message
  }
}

watch([input, () => draft.picked, () => draft.off, () => skillRevisionFor(props.agentId)], () => {
  check++
  clearTimeout(resolveTimer)
  const names = new Set(mentions(input.value).map(t => nameKey(t.name)))
  draft.mentioned = draft.mentioned.filter(s => names.has(nameKey(s.name)))
  warning.value = ''
  unknown.value = []
  if (!draft.off && (draft.picked.length || names.size)) resolveTimer = setTimeout(verify, 280)
}, { immediate: true })

function locate(token: Mention) {
  close()
  props.editor?.focus()
  props.editor?.setSelectionRange(token.start, token.end)
}

async function prepare() {
  close()
  return verify()
}
defineExpose({ suggest, onKey, prepare })
onMounted(() => {
  try { showNotice.value = localStorage.getItem(noticeKey) !== '1' } catch { /* 继续显示提示 */ }
  document.addEventListener('pointerdown', outside)
  document.addEventListener('focusin', outside)
})
onBeforeUnmount(() => {
  check++
  lookup++
  clearTimeout(searchTimer)
  clearTimeout(resolveTimer)
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('focusin', outside)
})
</script>

<template>
  <div ref="root" class="skill-strip">
    <button class="chip skill-toggle" aria-label="选择技能" :aria-expanded="opened" :disabled="!!draft.pending"
      :class="{ used: tags.length }" @click="opened ? close() : show()">
      <Puzzle :size="14" />{{ draft.off ? '本次不使用技能' : tags.length ? '已选 ' + tags.length + ' 项' : '技能 · 自动' }}<ChevronDown :size="13" />
    </button>
    <div v-if="tags.length || unresolved.length" class="skill-tags">
      <span v-for="tag in tags" :key="tag.skillId" class="skill-tag">
        <button :title="tag.name + ' · ' + source[tag.scope] + ' v' + tag.version" :disabled="!!draft.pending" @click="show(tag.name)">
          <strong>{{ tag.name }}</strong> {{ source[tag.scope] }} v{{ tag.version }}
        </button>
        <button :aria-label="'移除技能 ' + tag.name" title="移除选择和对应点名" :disabled="!!draft.pending" @click="forget(tag)"><X :size="12" /></button>
      </span>
      <button v-for="item in unresolved" :key="item.start" class="unknown" :title="reasons[item.reason] || item.reason"
        @click="locate(item)">&dollar;{{ item.name }} · 未识别</button>
    </div>
    <div v-if="showNotice && !draft.off && (initial?.total || tags.length)" class="skill-notice" role="note">
      <span>自动匹配会把本次目标和可用技能的名称、说明、ID 发给当前模型。技能正文、已读资料和获准分享的结果可能留在会话中。停用只影响后续加载，可新建会话隔离旧内容。</span>
      <button aria-label="关闭技能使用提示" title="不再提示" @click="dismissNotice"><X :size="14" /></button>
    </div>
    <div v-if="warning || unresolved.length" role="alert" class="skill-warning">
      <span>{{ warning || '点击标红的名称修改，或在 $ 前加反斜杠转为普通文字。' }}</span>
      <button v-if="unresolved.length" :disabled="!!draft.pending" @click="setMode(true)">按普通文字处理（本次关闭全部技能）</button>
      <button v-else :disabled="!!draft.pending" @click="verify">重新核对</button>
    </div>
    <div v-if="opened" ref="menu" class="skill-menu" @keydown.esc.stop.prevent="close">
      <template v-if="!completing">
        <div class="modes">
          <button :aria-pressed="!draft.off && !tags.length" title="清除选择和已解析的点名" @click="setMode(false)">自动匹配</button>
          <button :aria-pressed="draft.off" @click="setMode(true)">本次不使用技能</button>
        </div>
        <p v-if="!draft.off && !tags.length && initial?.total" class="caption">自动匹配可能额外调用一次模型。</p>
        <label class="lookup">
          <Search :size="14" /><input ref="search" v-model="query" aria-label="搜索技能" placeholder="搜索技能名称或说明" @input="page = 1" @keydown="onKey" />
        </label>
      </template>
      <p v-else class="caption">点名技能 · ↑ ↓ 选择，Enter 插入</p>
      <p v-if="error" class="skill-warning" role="alert">{{ error }} <button v-if="!list" @click="load">重试</button></p>
      <p v-if="busy" class="caption">正在读取可用技能…</p>
      <p v-else-if="list && !list.items.length" class="caption">{{ query ? '没有匹配的可用技能' : '当前助手暂无可用技能' }}</p>
      <div v-else class="options">
        <button v-for="(item, index) in list?.items" :key="item.id" :class="{ highlight: index === active }"
          :aria-label="(completing ? '插入 ' : tags.some(t => t.skillId === item.id) ? '取消选择 ' : '选择 ') + item.name"
          :aria-pressed="tags.some(t => t.skillId === item.id)" :title="item.description" @pointermove="active = index" @click="choose(item)">
          <span><strong>{{ item.name }}</strong><small>{{ item.description }}</small></span>
          <small>{{ source[item.scope] }} v{{ item.version }}</small>
          <Check :size="15" />
        </button>
      </div>
      <div class="bottom">
        <button @click="close(); emit('manage')">管理技能</button>
        <template v-if="page > 1 || hasMore">
          <button aria-label="上一页技能" :disabled="page === 1 || busy" @click="page--"><ChevronLeft :size="15" /></button>
          {{ page }}
          <button aria-label="下一页技能" :disabled="!hasMore || busy" @click="page++"><ChevronRight :size="15" /></button>
        </template>
        <button @click="close(); editor?.focus()">完成</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.skill-strip,.skill-tags,.skill-tag,.skill-warning,.modes,.lookup,.bottom { display:flex; align-items:center; gap:6px }
.skill-strip { position:relative; margin-bottom:5px; font-size:12px; flex-wrap:wrap; align-items:flex-start }
.skill-toggle { flex:none; height:25px; padding-inline:5px; background:var(--tint) }
.skill-toggle.used,.skill-tag { color:var(--deep); background:var(--peach) }
.skill-tags { overflow:auto; max-height:87px; flex-wrap:wrap; min-width:0; flex:1; scrollbar-width:thin }
.skill-tag { border-radius:7px; padding:3px 5px 3px 8px; gap:4px; flex:none; white-space:nowrap; max-width:100% }
.skill-tag button { min-width:0; gap:4px }
.skill-tag strong { max-width:10em; min-width:0; overflow:hidden; text-overflow:ellipsis }
.skill-tag button:last-child { width:18px; height:18px; flex:none }
.skill-notice { display:flex; align-items:flex-start; gap:4px; flex:0 0 100%; line-height:1.55; color:var(--sub) }
.skill-notice button { width:20px; height:20px; flex:none; border-radius:5px }
.skill-notice button:hover { background:var(--tint); color:var(--ink) }
.skill-warning { color:#ad3b26; flex:0 0 100%; flex-wrap:wrap; overflow-wrap:anywhere }
.skill-warning button,.bottom button { color:var(--deep); font-weight:600 }
.unknown { color:#ad3b26; background:#ffede8; padding:3px 7px; flex:none; max-width:100%; overflow-wrap:anywhere }
.skill-menu { position:absolute; bottom:calc(100% + 10px); left:0; width:min(370px,100%); z-index:4; max-height:min(43dvh,380px);
  display:flex; flex-direction:column; gap:7px; padding:10px; overflow:auto; border-radius:14px; background:white;
  border:1px solid var(--line); box-shadow:0 8px 32px #24261e1c }
.modes { background:var(--tint); border-radius:9px; padding:3px }
.modes button { flex:1; min-height:26px; color:var(--sub); border-radius:7px }
.modes button[aria-pressed=true] { background:white; color:var(--ink); box-shadow:0 1px 3px #24261e12 }
.lookup { padding:5px 7px; color:var(--muted); border-bottom:1px solid var(--line) }
.lookup input { border:0; outline:none; color:var(--ink); min-width:0; flex:1; font-size:13px }
.caption { color:var(--sub); padding:4px }
.options { min-height:56px; overflow:auto; scrollbar-width:thin; overscroll-behavior:contain }
.options button { width:100%; padding:7px; text-align:left; font-size:13px }
.options .highlight,.options button:focus-visible { background:var(--tint) }
.options span { display:grid; min-width:0; flex:1; gap:2px }
.options strong,.options small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.options small { color:var(--muted) }
.options button[aria-pressed=false] svg { visibility:hidden }
.options svg { color:var(--deep) }
.bottom { border-top:1px solid var(--line); padding:5px 4px 0 }
.bottom button { min-height:24px }
.bottom button:first-child { margin-right:auto; color:var(--sub) }
.bottom button:last-child { margin-left:6px }
</style>
