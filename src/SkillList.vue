<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Check, ChevronLeft, ChevronRight, CircleAlert, Copy, Ellipsis, FileText, History, Link2, Pencil, Plus, RefreshCw, Search, Upload } from 'lucide-vue-next'
import { store, refreshSkillViews, skillRevisionFor } from './store'
import { baseOf, healthLabels, reasons, sources, type Page, type SkillAction, type SkillItem, type SkillSpace } from './skills'
import { effectiveSkills, publicSpace, refreshSkills, setPreference, skillList } from './skillApi'
import { taskTime } from './tasks'

const props = defineProps<{ space: SkillSpace, tab: 'library' | 'private' | 'public' | 'effective' }>()
const emit = defineEmits<{
  action: [item: SkillItem, kind: 'view' | 'edit' | 'history' | 'copy' | 'publish' | 'relink' | 'delete' | 'export']
  start: [mode: 'create' | 'import' | 'link']
  preview: [item: SkillItem, action: SkillAction]
}>()
const managed = computed(() => props.tab === 'library' || props.tab === 'private')
const data = shallowRef<Page<SkillItem>>()
const filter = ref({ q: '', source: '', health: '', enabled: '' })
const filtered = computed(() => Object.values(filter.value).some(Boolean))
const page = ref(1)
const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / (data.value?.pageSize || 20))))
const error = ref('')
const note = ref('')
const attention = ref(false)
const loading = ref(false)
const busy = ref(false)
const disabled = computed(() => loading.value || busy.value || !!error.value || !store.p7)
const actor = computed(() => { const space = props.space; return space.scope === 'PRIVATE' ? store.agents.find(a => a.id === space.agentId) : undefined })
let request = 0

async function load(background = false) {
  const id = ++request
  // SSE 补查不打断已有行的点击。写入仍由预览修订号或原偏好校验，手动切页和筛选继续锁定操作。
  if (!background || !data.value || error.value) loading.value = true
  try {
    const list = managed.value ? await skillList(props.space, filter.value, page.value)
      : await effectiveSkills(actor.value!.id, props.tab === 'public' ? 'PUBLIC' : 'EFFECTIVE', filter.value.q, page.value)
    if (request !== id) return
    error.value = ''
    data.value = list
    if (page.value > pages.value) page.value = pages.value
  } catch (cause) {
    if (request === id) error.value = (cause as Error).message
  } finally {
    if (request === id) loading.value = false
  }
}
// 只有初次打开或用户主动操作触发同步。SSE 和翻页只查询，避免同步事件循环。
async function sync(skillId?: string, silent = false) {
  if (busy.value || !store.p7) return
  busy.value = true
  note.value = ''
  let issue = ''
  try {
    const targets = props.tab === 'public' ? [publicSpace] : props.tab === 'effective' ? [publicSpace, props.space] : [props.space]
    const results = (await Promise.all(targets.map(space => refreshSkills(space, skillId)))).flatMap(r => r.items)
    const updated = results.filter(item => item.status === 'UPDATED').length
    const errors = results.filter(item => item.status === 'UNAVAILABLE').length
    attention.value = !!errors
    if (!silent || updated || errors) note.value = '已检查 ' + results.length + ' 项关联，更新 ' + updated + ' 项，不可用 ' + errors + ' 项。'
    if (results.some(item => item.errorCode==='SKILL_WRITE_UNCERTAIN')) {
      note.value += ' 存在写回结果不确定的原件，请人工核对后重新关联。'
    }
    if (errors || updated) refreshSkillViews()
  } catch (cause) {
    issue = '未能检查关联更新。' + (cause as Error).message
  } finally {
    busy.value = false
    await load()
    if (issue) error.value = issue
  }
}
async function changePreference(item: SkillItem) {
  if (!item.preference || !actor.value || disabled.value) return
  busy.value = true
  note.value = ''
  try {
    await setPreference(actor.value.id, item.id, item.preference === 'FOLLOW' ? 'DISABLED' : 'FOLLOW', item.preference)
    refreshSkillViews()
    attention.value = false
    note.value = '已更新「' + actor.value.name + '」的设置，其他智能体不受影响。'
  } catch (cause) {
    attention.value = true
    note.value = (cause as Error).message + ' 请核对实际设置。'
    await load()
  } finally { busy.value = false }
}
function status(item: SkillItem) {
  if (item.reason==='SOURCE_INVALID' && item.health!=='READY') return healthLabels[item.health] ?? item.health
  if (item.reason) return reasons[item.reason] ?? item.reason
  if (item.health !== 'READY') return healthLabels[item.health] ?? item.health
  if (!item.enabled) return '已停用'
  if (actor.value && !actor.value.enabled) return '智能体已停用'
  return item.effective === false ? '当前不可用' : '可用'
}
function showMenu(event: MouseEvent) {
  const el = (event.currentTarget as HTMLElement).nextElementSibling as HTMLElement
  el.showPopover()
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  el.style.left = Math.max(6, rect.right - el.offsetWidth) + 'px'
  el.style.top = Math.max(6, rect.bottom + el.offsetHeight + 8 < innerHeight ? rect.bottom + 4 : rect.top - el.offsetHeight - 4) + 'px'
}
watch(filter, (_,__,cleanup) => {
  request++
  loading.value = true
  const timer = setTimeout(() => { if (page.value === 1) void load(); else page.value = 1 }, 230)
  cleanup(() => clearTimeout(timer))
}, { deep: true })
watch(page, () => load())
watch(() => skillRevisionFor(actor.value?.id), () => { if (!busy.value && store.p7) void load(true) })
function checkExternal() {
  if (document.visibilityState === 'visible') void sync(undefined,true)
}
document.addEventListener('visibilitychange',checkExternal)
onBeforeUnmount(() => document.removeEventListener('visibilitychange',checkExternal))
void sync(undefined, true)
</script>

<template>
  <div class="sk-list">
    <div class="sk-tools">
      <label class="sk-search"><Search :size="16"/><input v-model="filter.q" type="search" placeholder="搜索名称或说明" aria-label="搜索名称或说明"></label>
      <template v-if="managed">
        <select v-model="filter.source" class="field" aria-label="筛选来源">
          <option value="">全部来源</option><option v-for="(label,key) in sources" :key="key" :value="key">{{ label }}</option>
        </select>
        <select v-model="filter.enabled" class="field" aria-label="筛选启用状态">
          <option value="">启用状态</option><option value="true">已启用</option><option value="false">已停用</option>
        </select>
        <select v-model="filter.health" class="field" aria-label="筛选可用状态">
          <option value="">全部状态</option><option v-for="(label,key) in healthLabels" :key="key" :value="key">{{ label }}</option>
        </select>
      </template>
      <button class="icon-btn" aria-label="检查关联更新" title="检查关联更新" :disabled="busy || !store.p7" @click="sync()"><RefreshCw :size="16"/></button>
      <div v-if="managed" class="sk-inline sk-right">
        <button class="btn" :disabled="!store.p7" @click="emit('start','import')"><Upload :size="14"/>导入副本</button>
        <button class="btn" :disabled="!store.p7" @click="emit('start','link')"><Link2 :size="14"/>关联目录</button>
        <button class="btn primary" :disabled="!store.p7" @click="emit('start','create')"><Plus :size="16"/>新建{{ actor ? '专属' : '' }} Skill</button>
      </div>
    </div>
    <p v-if="tab === 'public'" class="sk-muted">这里只调整「{{ actor?.name }}」的使用偏好。公共总开关和内容由 Skills 中心管理。</p>
    <p v-if="error" class="sk-error" role="alert">{{ error }} <button class="btn" @click="sync()">重试</button></p>
    <p v-if="note" :class="attention ? 'sk-warn' : 'sk-notice'" role="status">{{ note }}</p>
    <div class="sk-scroll" :aria-busy="busy || loading">
      <div v-if="!data && (busy || loading)" class="empty">正在读取技能…</div>
      <div v-else-if="!error && data && !data.items.length" class="empty">
        <FileText :size="32" color="var(--muted)"/>
        <h2>{{ filtered ? '没有符合条件的技能' : tab === 'effective' ? '当前没有可用技能' : '还没有' + (tab === 'private' ? '专属' : '公共') + '技能' }}</h2>
        <button v-if="filtered" class="btn" @click="filter = {q:'',source:'',health:'',enabled:''}">清空筛选</button>
        <p v-else-if="managed">从右上角新建技能，或接入本机已有的技能目录。</p>
        <p v-else-if="tab === 'effective'">请在专属和公共页签检查启用状态、偏好与来源。</p>
      </div>
      <template v-else-if="data?.items.length">
        <div class="sk-grid sk-th"><span>技能名称及说明</span><span>归属与来源</span><span>版本 / 最近更新</span>
          <span>实际状态</span><span>{{ tab === 'public' ? '本助手设置' : tab === 'library' ? '全局启用' : tab === 'private' ? '启用' : '开关' }}</span><span>操作</span></div>
        <div v-for="item in data.items" :key="item.id" class="sk-grid sk-row">
          <div class="sk-title">
            <button class="sk-link" @click="emit('action', item, 'view')">{{ item.name }}</button>
            <p :title="item.description">{{ item.description }}</p>
          </div>
          <span>{{ item.scope === 'PUBLIC' ? '公共' : '专属' }}<small>{{ sources[item.source] }}</small></span>
          <span>v{{ item.version }}<small>{{ taskTime(item.updatedAt) }}</small></span>
          <span class="sk-health" :class="{ok:status(item)==='可用',bad:item.health!=='READY'}">
            <Check v-if="status(item)==='可用'" :size="14"/><CircleAlert v-else-if="item.health!=='READY'" :size="14"/>
            {{ status(item) }}
          </span>
          <div>
            <small v-if="tab==='effective'">{{ item.enabled ? '已启用' : '已停用' }}</small>
            <button v-if="managed" role="switch" :aria-checked="item.enabled" :aria-label="(item.enabled ? '停用' : '启用') + item.name"
              :title="tab === 'library' ? '预览对所有智能体的影响' : '预览对当前智能体的影响'" class="sk-toggle"
              :disabled="disabled || item.health==='CLEANUP_PENDING'" @click="emit('preview',item,{action:'SET_ENABLED',...baseOf(item),enabled:!item.enabled})"><i/></button>
            <template v-if="tab==='public'">
              <small>平台{{ item.enabled ? '已启用' : '已停用' }}</small>
              <select :value="item.preference" :aria-label="item.name + ' 本助手设置'" class="field sk-pref"
                :disabled="disabled || !item.preference" @change="($event.target as HTMLSelectElement).value = item.preference!; changePreference(item)">
                <option value="FOLLOW">跟随公共设置</option><option value="DISABLED">仅本助手停用</option>
              </select>
            </template>
          </div>
          <small v-if="item.health==='CLEANUP_PENDING'">请前往待清理核对</small>
          <div v-else class="sk-inline">
            <button v-if="managed && item.health==='REPLACED'" class="sk-link" :disabled="disabled" @click="emit('action',item,'relink')">重新关联</button>
            <button v-else-if="managed" class="icon-btn" :disabled="disabled" title="编辑"
              :aria-label="'编辑' + item.name" @click="emit('action',item,'edit')"><Pencil :size="15"/></button>
            <button v-else-if="tab==='public'" class="icon-btn" title="复制为专属" :disabled="disabled" :aria-label="'复制为专属 ' + item.name"
              @click="emit('action',item,'copy')"><Copy :size="15"/></button>
            <button class="icon-btn" :aria-label="'版本历史 ' + item.name" title="版本历史" @click="emit('action',item,'history')"><History :size="16"/></button>
            <button class="icon-btn" :aria-label="'更多操作 ' + item.name" @click="showMenu($event)"><Ellipsis :size="17"/></button>
            <div popover="auto" class="side-menu sk-menu" @click="($event.currentTarget as HTMLElement).hidePopover()">
              <button @click="emit('action',item,'view')">查看详情</button>
              <button @click="emit('action',item,'export')">导出 v{{ item.version }}（ZIP）</button>
              <template v-if="managed">
                <button v-if="item.source==='LINKED'" :disabled="disabled" @click="sync(item.id)">检查关联更新</button>
                <button v-if="item.source==='LINKED'" :disabled="disabled" @click="emit('action',item,'relink')">重新关联</button>
                <button :disabled="disabled" @click="emit('action',item,'copy')">{{ actor ? '复制给其他智能体' : '复制到智能体' }}</button>
                <button v-if="actor" :disabled="disabled" @click="emit('action',item,'publish')">发布为公共技能</button>
                <button class="side-delete" :disabled="disabled" @click="emit('action',item,'delete')">{{ item.source==='LINKED' ? '解除关联' : '删除技能和历史' }}</button>
              </template>
            </div>
          </div>
        </div>
      </template>
    </div>
    <div v-if="data?.total" class="sk-pages">
      <span>{{ loading || busy ? '更新中…' : '共 ' + data.total + ' 项' }}</span>
      <button class="icon-btn" aria-label="上一页" :disabled="page===1 || loading" @click="page--"><ChevronLeft :size="16"/></button>
      {{ page }} / {{ pages }}
      <button class="icon-btn" aria-label="下一页" :disabled="page>=pages || loading" @click="page++"><ChevronRight :size="16"/></button>
    </div>
  </div>
</template>
