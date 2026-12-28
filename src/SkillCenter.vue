<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, Boxes, History, Trash2, X } from 'lucide-vue-next'
import { detectP7, refreshSkillViews, store } from './store'
import { baseOf, reconcileCleanups, spaceOf, type ScanMode, type SkillAction, type SkillItem, type SkillSpace } from './skills'
import { cleanupList, publicSpace, skillDetail } from './skillApi'
import SkillList from './SkillList.vue'
import SkillHistory from './SkillHistory.vue'
import SkillCleanup from './SkillCleanup.vue'
import SkillDelete from './SkillDelete.vue'
import SkillPreview from './SkillPreview.vue'
import './skills.css'

const SkillEditor = defineAsyncComponent(() => import('./SkillEditor.vue'))
const SkillImport = defineAsyncComponent(() => import('./SkillImport.vue'))
const emit = defineEmits<{ task: [agentId: string, conversationId: string, id: string], execution: [agentId: string, id: string] }>()
const dialog = ref<HTMLDialogElement>()
const editor = ref<InstanceType<typeof SkillEditor>>()
const importer = ref<InstanceType<typeof SkillImport>>()
const visible = ref(false)
const space = shallowRef<SkillSpace>(publicSpace)
const agentId = computed(() => space.value.scope === 'PRIVATE' ? space.value.agentId : undefined)
const actor = computed(() => store.agents.find(a => a.id === agentId.value))
const tabs = { private: '专属 Skills', public: '公共 Skills', effective: '当前可用 Skills' }
const tab = ref<keyof typeof tabs | 'library'>('library')
const pages = { list: '', history: '版本历史', records: '管理记录', cleanup: '待清理', editor: '', scan: '本地接入', delete: '删除预览' }
const page = ref<keyof typeof pages>('list')
const item = shallowRef<SkillItem>()
const version = ref<number>()
const fromHistory = ref(false)
const scanMode = ref<ScanMode>('IMPORT')
const action = shallowRef<SkillAction>()
const exporting = shallowRef<SkillItem>()
const busy = ref(false)
const message = ref('')
const warning = ref('')
const source = computed(() => item.value ? spaceOf(item.value) : space.value)
const authorized = computed(() => !!store.p7 && (!agentId.value || !!actor.value))
let opening = 0

function guard() {
  if (busy.value) return false
  if (importer.value?.uncertain) return window.confirm('接入结果仍待核对。离开后将失去原批次查询入口，确定离开吗？')
  return !editor.value?.dirty || window.confirm('修改还没有保存，确定放弃这些修改吗？')
}
function beforeUnload(e: BeforeUnloadEvent) {
  if (busy.value || editor.value?.dirty || importer.value?.uncertain) { e.preventDefault(); e.returnValue = true }
}
function show(next: keyof typeof pages, target?: SkillItem) {
  item.value = target
  version.value = undefined
  fromHistory.value = false
  message.value = ''
  warning.value = ''
  action.value = undefined
  exporting.value = undefined
  page.value = next
}
async function open(agent?: string, id?: string, v?: number) {
  if (!guard()) return
  const current = ++opening
  space.value = agent ? { scope: 'PRIVATE', agentId: agent } : publicSpace
  tab.value = agent ? 'private' : 'library'
  show('list')
  visible.value = true
  dialog.value?.showModal()
  window.addEventListener('beforeunload', beforeUnload)
  if (!agent && store.p7) void refreshCount()
  if (id && v != null) {
    try {
      const target = await skillDetail(space.value, id)
      if (current === opening && page.value === 'list' && !action.value) perform(target, 'view', v)
    } catch (cause) {
      if (current === opening) warning.value = '无法打开指定版本。' + (cause as Error).message
    }
  }
}
defineExpose({ open })
let listed = new Set<string>()
let cleanupRequest = 0
async function refreshPending() {
  const request = ++cleanupRequest
  const entries = await cleanupList()
  if (request === cleanupRequest) listed = reconcileCleanups(store.cleanups, listed, entries)
}
async function refreshCount() {
  try { await refreshPending() }
  catch (cause) { warning.value = '无法查询未完成清理。' + (cause as Error).message }
}
watch(() => store.cleanupRevision, () => {
  if (visible.value && !agentId.value && page.value !== 'cleanup' && store.p7) void refreshCount()
})
function close() {
  if (!guard()) return
  opening++
  visible.value = false
  dialog.value?.close()
  window.removeEventListener('beforeunload', beforeUnload)
}
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
function back() {
  if (busy.value) return
  if (exporting.value) { exporting.value = undefined; return }
  if (action.value) { action.value = undefined; return }
  if (page.value === 'list') return close()
  if (guard()) show(fromHistory.value ? 'history' : 'list', fromHistory.value ? item.value : undefined)
}
function start(mode: 'create' | 'import' | 'link') {
  if (mode === 'create') return show('editor')
  scanMode.value = mode === 'link' ? 'LINK' : 'IMPORT'
  show('scan')
}
function preview(target: SkillItem | undefined, request: SkillAction) {
  warning.value = message.value = ''
  item.value = target
  action.value = request
}
type Command = 'view' | 'edit' | 'history' | 'copy' | 'publish' | 'restore' | 'relink' | 'delete' | 'export'
async function perform(target: SkillItem, command: Command, v = target.version) {
  if (busy.value) return
  if (target.health === 'CLEANUP_PENDING') {
    warning.value = '清理未完成，请从 Skills 中心的「待清理」核对剩余项。'
    return
  }
  if (command === 'export') {
    exporting.value = { ...target, version:v }
    return
  }
  if (command === 'view' || command === 'edit') {
    const history = page.value === 'history'
    show('editor', target)
    version.value = command === 'view' ? v : undefined
    fromHistory.value = history
    return
  }
  if (command === 'delete' || command === 'history') return show(command, target)
  const base = baseOf(target)
  if (command === 'restore') return preview(target, { ...base, action: 'RESTORE', fromVersion: v })
  if (command === 'relink') return preview(target, { ...base, action: 'RELINK', rootPath: '' })
  const publish = command === 'publish'
  preview(target, { ...base, action: publish ? 'PUBLISH' : 'COPY', fromVersion: v,
    targetScope: publish ? 'PUBLIC' : 'PRIVATE', targetAgentId: publish ? null : target.scope === 'PUBLIC' ? agentId.value ?? null : null,
    targetName: target.name, enabled: publish })
}
async function locate(path?: string, line?: number) {
  action.value = undefined
  await nextTick()
  await editor.value?.locate(path, line)
}
function done(text: string) {
  show('list')
  message.value = text
  refreshSkillViews()
}
function task(id: string, owner = agentId.value) {
  if (!owner || !guard()) return
  close()
  emit('task', owner, '', id)
}
watch(authorized, ok => { if (!ok && visible.value) refreshSkillViews() })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="sk-center" aria-labelledby="sk-title" @cancel.prevent="back">
      <template v-if="visible">
        <div class="sk-head">
          <button v-if="exporting || action || (page !== 'list' && page !== 'editor')" class="icon-btn" aria-label="返回上一级" :disabled="busy" @click="back"><ArrowLeft :size="18"/></button>
          <Boxes v-else :size="20" color="var(--accent)"/>
          <h2 id="sk-title" :title="actor?.name">{{ agentId ? (actor?.name || '已移除的智能体') + ' · Skills 管理' : 'Skills 中心' }}</h2>
          <span v-if="agentId && !actor?.enabled" class="sk-muted">已停用</span>
          <span v-if="page==='list' && !action && !agentId" class="sk-muted">公共技能</span>
          <span v-if="!action && pages[page]" class="sk-muted">{{ pages[page] }}</span>
          <div class="sk-inline sk-right">
            <template v-if="page==='list' && !action && !exporting">
              <button class="btn" @click="show('records')"><History :size="15"/>管理记录</button>
              <button v-if="!agentId" class="btn" @click="show('cleanup')"><Trash2 :size="14"/>待清理{{ store.cleanups.size || '' }}</button>
            </template>
            <button class="icon-btn" aria-label="关闭技能管理" :disabled="busy" @click="close"><X :size="18"/></button>
          </div>
        </div>
        <p v-if="!authorized" role="alert" class="sk-error">{{ !store.p7 ? store.skillError || '当前服务未提供技能管理。' : '此智能体已移除，请保留所需内容并关闭。' }}
          <button v-if="!store.p7" class="btn" @click="detectP7">重试</button>
        </p>
        <p v-if="warning" role="alert" class="sk-error">{{ warning }}</p>
        <p v-if="message" role="status" class="sk-notice">{{ message }}</p>
        <div v-show="!action && !exporting" class="sk-body">
          <div v-show="page==='list'" class="sk-body">
            <div v-if="agentId" class="sk-tabs">
              <button v-for="(label,key) in tabs" :key="key" :aria-pressed="tab===key" @click="tab=key; message=warning=''">{{ label }}</button>
            </div>
            <SkillList v-if="authorized" :key="tab" :space="space" :tab="tab" @action="perform" @start="start" @preview="preview"/>
          </div>
          <SkillEditor v-if="page==='editor'" ref="editor" :space="source" :item="item" :version="version"
            @back="back" @history="guard() && show('history',item)" @preview="preview(item,$event)"/>
          <SkillImport v-if="page==='scan'" ref="importer" :space="space" :mode="scanMode" :allowed="authorized" @busy="busy=$event" @done="done"/>
          <SkillHistory v-if="page==='history' || page==='records'" :item="item" :space="source" :agent-id="agentId"
            @action="perform" @task="task" @execution="agentId && emit('execution',agentId,$event)"/>
          <SkillDelete v-if="page==='delete' && item" :item="item" :space="source" :allowed="authorized" @busy="busy=$event" @done="done" @task="task" @cleanup="show('cleanup')"/>
          <SkillCleanup v-if="page==='cleanup'" :refresh="refreshPending" @busy="busy=$event"/>
        </div>
        <SkillHistory v-if="exporting" :space="spaceOf(exporting)" :exporting="exporting" @busy="busy=$event" @back="back"/>
        <SkillPreview v-if="action" :space="source" :action="action" :item="item" :allowed="authorized"
          @back="back" @busy="busy=$event" @done="done" @locate="locate" @conflict="editor?.reload()"/>
      </template>
    </dialog>
  </Teleport>
</template>
