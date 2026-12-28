<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, FileClock, Files, RefreshCw, Replace } from 'lucide-vue-next'
import { ApiError } from './api'
import { store, skillRevisionFor } from './store'
import { taskTime } from './tasks'
import { baseOf, healthLabels, sizeLabel, type SkillAction, type SkillChange, type SkillDetail,
  type SkillItem, type SkillSpace } from './skills'
import { skillDetail, skillDiff, skillFile, skillVersion } from './skillApi'
import { byteCount, entry, entryError, localPaths, manifestError, previewImage, readHeader, rebaseFiles, scriptType,
  template, toInput, updateHeader, uploadAsText, type DraftFile } from './skillFiles'
import SkillFileTree from './SkillFileTree.vue'
import SkillFilePreview from './SkillFilePreview.vue'
import SkillDiff from './SkillDiff.vue'
import './skill-editor.css'

const props = defineProps<{ space: SkillSpace, item?: SkillItem, version?: number }>()
const emit = defineEmits<{ preview: [action: SkillAction], history: [], back: [] }>()
const base = shallowRef<SkillDetail>()
const files = ref<DraftFile[]>([])
const current = ref(entry)
const active = computed(() => files.value.find(file => file.path === current.value))
const main = computed(() => files.value.find(file => file.path === entry))
const meta = computed(() => readHeader(main.value?.text ?? ''))
const enabled = ref(true)
const readonly = computed(() => props.version != null)
const loading = ref(false)
const fetching = ref(false)
const busy = ref(false)
const error = ref('')
const readError = ref('')
const viewing = ref(false)
const treeVisible = ref(false)
const editor = ref<HTMLTextAreaElement>()
const upload = ref<HTMLInputElement>()
const limits = computed(() => store.skillCapabilities?.limits)
const total = computed(() => files.value.reduce((sum, file) => sum + byteCount(file), 0))
const changed = computed(() => localPaths(base.value?.files ?? [], files.value))
const dirty = computed(() => !readonly.value && (base.value ? changed.value.size > 0 :
  !props.item && (files.value.length > 1 || main.value?.text !== template || !enabled.value)))
const runtime = computed(() => store.skillCapabilities?.runtimes.find(runtime => runtime.type === scriptType(current.value)))
const destination = computed(() => props.space.scope === 'PUBLIC' ? '公共' : '专属')
const pending = shallowRef<{ detail: SkillDetail, changes: SkillChange[] }>()
const overlap = computed(() => pending.value?.changes.filter(change => changed.value.has(change.path)) ?? [])
const choices = ref<Record<string, 'local' | 'remote'>>(Object.create(null))
const compare = ref(false)
let revision = 0
let reading = 0
let uploadingTo = ''
let replacing = false
let disposed = false

// 版本视图始终从该版本清单取文件。编辑时只读取当前选中的文本和位图，其余附件原样保留。
async function loadFile(file: DraftFile, version: number, force = false) {
  if (!props.item || !file.original || file.text != null || file.blob) return
  const text = file.original.editable || file.path === entry
  if (!text && !previewImage(file) && !force) return
  const blob = await skillFile(props.space, props.item.id, version, file.original.path)
  if (text) {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer())
    // 快速切走再切回时，同一文件可能已有另一请求读完、用户已开始编辑。
    if (file.text === undefined) file.text = file.originalText = source
  } else file.blob = blob
}

async function open(path: string) {
  const request = ++reading
  current.value = path
  treeVisible.value = false
  viewing.value = readonly.value
  readError.value = ''
  const file = active.value
  fetching.value = !!file
  try {
    if (file && base.value) await loadFile(file, base.value.version)
  } catch (cause) {
    if (request === reading) readError.value = cause instanceof ApiError && cause.code === 'SKILL_FILE_NOT_FOUND'
      ? '此版本的文件已不存在，请核对文件清单：' + path : (cause as Error).message
  } finally {
    if (request === reading) fetching.value = false
  }
}

async function locate(path = entry, line = 1) {
  if (!files.value.some(file => file.path === path)) return
  await open(path)
  await nextTick()
  const field = editor.value
  if (!field) return
  field.focus()
  const offset = field.value.split('\n').slice(0, line - 1).reduce((sum, item) => sum + item.length + 1, 0)
  field.setSelectionRange(offset, field.value.indexOf('\n', offset) < 0 ? field.value.length : field.value.indexOf('\n', offset))
}

function install(detail: SkillDetail, rows: DraftFile[]) {
  base.value = detail
  files.value = rows
  pending.value = undefined
  compare.value = false
  error.value = ''
  void open(rows.some(row => row.path === current.value) ? current.value : entry)
}

// 其他窗口发出事件时只能更新候选基准，不能替换正在编辑的草稿。
async function reload() {
  if (!props.item) return
  const request = ++revision
  loading.value = !base.value
  error.value = ''
  try {
    const { space, item, version } = props
    // 新版发布后仍按点选版本打开，旧快照不能借用当前关联路径和同步时间。
    let detail: SkillDetail
    if (version == null) detail = await skillDetail(space, item.id)
    else {
      const latest = item.version === version ? await skillDetail(space, item.id) : undefined
      detail = latest?.version === version ? latest :
        { ...item, version, files: (await skillVersion(space, item.id, version)).files,
          externalPath: undefined, lastSyncAt: undefined }
    }
    if (request !== revision) return
    const problem = manifestError(detail.files.map(original => ({ path: original.path })))
    if (problem) throw new Error(problem)
    const previous = base.value
    if (!readonly.value && previous && dirty.value) {
      if (detail.revision === previous.revision && detail.version === previous.version) return
      const changes = previous.version === detail.version ? [] :
        (await skillDiff(space, item.id, previous.version, detail.version)).changes
      if (request === revision) {
        choices.value = Object.create(null)
        pending.value = { detail, changes }
      }
    } else if (!previous || previous.revision !== detail.revision || previous.version !== detail.version ||
      previous.externalPath !== detail.externalPath || previous.lastSyncAt !== detail.lastSyncAt || previous.errorCode !== detail.errorCode) {
      install(detail, detail.files.map(original => ({ path: original.path, original })))
    }
  } catch (cause) {
    if (request === revision) error.value = (cause as Error).message
  } finally {
    if (request === revision) loading.value = false
  }
}

async function merge() {
  const next = pending.value
  if (!next || !base.value || busy.value || overlap.value.some(row => !choices.value[row.path])) return
  busy.value = true
  error.value = ''
  try {
    const local = new Set([...changed.value].filter(path => choices.value[path] !== 'remote'))
    const rows = rebaseFiles(next.detail.files, files.value, local)
    const problem = manifestError(rows)
    if (problem) throw new Error(problem)
    // 改名时旧路径可能已被外部移除，先从旧版本取出被明确保留的内容。
    for (const row of rows) {
      if (!row.replaced || row.blob || row.text != null) continue
      const original = files.value.find(file => file.path === row.path)!
      await loadFile(original, base.value.version, true)
      row.text = original.text
      row.blob = original.blob
    }
    await loadFile(rows.find(file => file.path === entry)!, next.detail.version)
    if (pending.value === next) install(next.detail, rows)
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}

watch(() => [props.item?.id, props.version, props.space.scope, props.space.scope === 'PRIVATE' && props.space.agentId], () => {
  ++revision
  base.value = undefined
  pending.value = undefined
  current.value = entry
  files.value = props.item ? [] : [{ path: entry, text: template }]
  enabled.value = true
  if (props.item) void reload()
}, { immediate: true })
watch(() => skillRevisionFor(props.space.scope === 'PRIVATE' ? props.space.agentId : undefined), () => {
  if (props.item && (!readonly.value || base.value?.externalPath)) void reload()
})
onBeforeUnmount(() => { disposed = true; ++revision; ++reading })
defineExpose({ dirty, reload, locate })

function editHeader(key: 'name' | 'description', event: Event) {
  if ((event as InputEvent).isComposing) return
  const file = main.value
  if (file?.text != null) file.text = updateHeader(file.text, key, (event.target as HTMLInputElement).value)
}
function updateFiles(next: DraftFile[], path: string) {
  files.value = next
  error.value = ''
  void open(path)
}
function chooseFiles(path: string, replace = false) {
  replacing = replace
  uploadingTo = path
  if (!upload.value) return
  upload.value.multiple = !replace
  upload.value.click()
}
async function importFiles() {
  const selected = [...(upload.value?.files ?? [])]
  if (!selected.length || !upload.value || busy.value || !limits.value) return
  upload.value.value = ''
  busy.value = true
  try {
    const retained = files.value.filter(file => !replacing || file.path !== uploadingTo)
    if (retained.length + selected.length > limits.value.maxFiles) throw new Error('最多允许 ' + limits.value.maxFiles + ' 个文件。')
    const bytes = retained.reduce((sum, file) => sum + byteCount(file), 0) + selected.reduce((sum, file) => sum + file.size, 0)
    if (bytes > limits.value.maxSkillBytes) throw new Error('总大小 ' + sizeLabel(bytes) + '，超过 ' + sizeLabel(limits.value.maxSkillBytes) + '。')
    const next = retained.slice()
    for (const file of selected) {
      const path = replacing ? uploadingTo : (uploadingTo ? uploadingTo + '/' : '') + file.name
      const previous = files.value.find(row => row.path === path)
      const row: DraftFile = { path, original: previous?.original, replaced: true }
      if (previous?.original?.editable || uploadAsText(path)) {
        if (file.size > limits.value.maxTextBytes) throw new Error(path + ' 超过文本限制 ' + sizeLabel(limits.value.maxTextBytes))
        row.text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      } else row.blob = file
      next.push(row)
    }
    const problem = manifestError(next)
    if (problem) throw new Error(problem)
    updateFiles(next, next[retained.length].path)
  } catch (cause) {
    error.value = cause instanceof TypeError ? '无法读取 UTF-8 文本，请检查文件格式。' : (cause as Error).message
  } finally {
    busy.value = false
  }
}

async function preview() {
  if (readonly.value || busy.value || pending.value || !store.p7 || !limits.value || base.value?.errorCode==='SKILL_WRITE_UNCERTAIN' ||
      main.value?.text == null || (props.item && !dirty.value)) return
  busy.value = true
  error.value = ''
  try {
    const problem = entryError(main.value.text ?? '') || manifestError(files.value)
    if (problem) {
      await open(entry)
      throw new Error(problem)
    }
    if (files.value.length > limits.value.maxFiles) throw new Error('共 ' + files.value.length + ' 个文件，超过上限 ' + limits.value.maxFiles + '。')
    if (total.value > limits.value.maxSkillBytes) throw new Error('技能大小超过上限 ' + sizeLabel(limits.value.maxSkillBytes) + '。')
    for (const file of files.value) {
      if (file.text !== undefined && byteCount(file) > limits.value.maxTextBytes) {
        await open(file.path)
        throw new Error(file.path + ' 超过单份文本限制 ' + sizeLabel(limits.value.maxTextBytes) + '。')
      }
    }
    const payload = await Promise.all(files.value.map(toInput))
    if (disposed || pending.value) return
    if (base.value) emit('preview', { action: 'EDIT', ...baseOf(base.value), baseVersion: base.value.version, files: payload })
    else if (!props.item) emit('preview', { action: 'CREATE', enabled: enabled.value, files: payload })
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="sf-editor" aria-label="技能编辑器" @keydown.ctrl.s.prevent="preview">
    <div class="sf-tools">
      <button type="button" class="icon-btn" aria-label="返回" :disabled="busy" @click="emit('back')"><ArrowLeft :size="18"/></button>
      <strong>{{ readonly ? '查看 v' + version : item ? '编辑' + destination + '技能' : '新建' + destination + '技能' }}</strong>
      <small v-if="base && !readonly">基准 v{{ base.version }}</small>
      <label v-if="!item"><input v-model="enabled" type="checkbox"/>创建后启用</label>
      <span v-if="dirty">未保存</span>
      <div class="sf-spacer"></div>
      <button v-if="item && !readonly" type="button" class="icon-btn" title="核对最新版本" aria-label="核对最新版本"
        :disabled="busy || loading" @click="reload"><RefreshCw :size="15"/></button>
      <button v-if="item" type="button" class="btn" :disabled="busy" @click="emit('history')"><FileClock :size="15"/>版本历史</button>
      <button v-if="!readonly" type="button" class="btn primary"
        :disabled="busy || loading || !!pending || !store.p7 || !limits || base?.errorCode==='SKILL_WRITE_UNCERTAIN' || main?.text == null || (!!item && !dirty)" @click="preview">
        {{ busy ? '处理中…' : base?.source === 'LINKED' ? '预览写回原目录' : '预览保存到' + destination + '空间' }}
      </button>
    </div>
    <p v-if="loading" role="status" class="sf-status">正在读取文件清单…</p>
    <p v-if="error" role="alert" class="sf-notice">{{ error }}
      <button v-if="item && !base" type="button" class="btn" @click="reload">重新读取</button>
    </p>
    <p v-if="base?.source === 'LINKED' && !readonly" class="sf-notice">保存将修改本机原文件　{{ base.externalPath || '待核实原路径' }}</p>
    <p v-if="base?.errorCode==='SKILL_WRITE_UNCERTAIN'" role="alert" class="sf-notice">写回结果待人工核对，请检查原件后重新关联。此处已暂停保存。</p>
    <p v-else-if="base?.source === 'LINKED' && base.externalPath" class="sf-status">
      当前关联目录　{{ base.externalPath }}　上次同步　{{ base.lastSyncAt ? taskTime(base.lastSyncAt) : '暂无记录' }}
    </p>
    <p v-if="base && base.health !== 'READY' && !readonly" class="sf-notice">{{ healthLabels[base.health] }}，请先核对来源和最新状态。</p>
    <div v-if="pending" class="sf-notice" role="alert">
      版本或设置已变化（当前 v{{ pending.detail.version }}），你的草稿已保留。
      <button type="button" class="btn" @click="compare = !compare">{{ compare ? '返回草稿' : '核对差异' }}</button>
    </div>
    <div v-if="pending && compare" class="sf-review" :inert="busy">
      <strong>基准 v{{ base?.version }} → 最新 v{{ pending.detail.version }}</strong>
      <p>最新设置为{{ pending.detail.enabled ? '启用' : '停用' }} · {{ healthLabels[pending.detail.health] }}　{{ pending.detail.externalPath }}</p>
      <SkillDiff :changes="pending.changes"/>
      <p>合并会保留双方在不同文件上的修改。对同一文件的修改需要逐项选择，合并后仍需预览并确认保存。</p>
      <label v-for="file in overlap" :key="file.path">{{ file.path }}
        <select v-model="choices[file.path]" class="field">
          <option :value="undefined" disabled>选择保留内容</option>
          <option value="local">{{ files.some(row => row.path === file.path) ? '保留草稿' : '按草稿删除' }}</option>
          <option value="remote">使用最新版本</option>
        </select>
      </label>
      <button type="button" class="btn primary" :disabled="busy || overlap.some(row => !choices[row.path])" @click="merge">合并到草稿</button>
    </div>
    <template v-else-if="files.length">
      <div class="sf-grid" :class="{ 'sf-show-tree': treeVisible }" :inert="busy">
        <SkillFileTree :current="current" :files="files" :readonly="readonly" @open="open" @change="updateFiles" @upload="chooseFiles"/>
        <div class="sf-content">
          <div class="sf-path">
            <button type="button" class="icon-btn sf-toggle" aria-label="展开或收起文件树" @click="treeVisible = !treeVisible"><Files :size="17"/></button>
            <strong :title="current">{{ current }}</strong>
            <div v-if="active?.text != null" class="sf-switch">
              <button type="button" :aria-pressed="!viewing" @click="viewing = false">源码</button>
              <button type="button" :aria-pressed="viewing" @click="viewing = true">预览</button>
            </div>
            <button v-if="!readonly" type="button" class="icon-btn" title="替换文件" aria-label="替换文件"
              @click="chooseFiles(current, true)"><Replace :size="16"/></button>
          </div>
          <p v-if="fetching" role="status" class="sf-status">正在读取文件…</p>
          <p v-else-if="readError" class="sf-notice" role="alert">{{ readError }}
            <button type="button" class="btn" @click="open(current)">重试</button>
          </p>
          <template v-else-if="active">
            <template v-if="current === entry && main?.text != null">
              <p v-if="meta.error" role="alert" class="sf-notice">{{ meta.error }}</p>
              <div v-else-if="!readonly && !viewing" class="sf-header">
                <label>名称<input :value="meta.name" class="field" autocomplete="off" placeholder="例如，周报整理"
                  @input="editHeader('name', $event)"/></label>
                <label>说明<textarea :value="meta.description" class="field" rows="1" placeholder="何时使用，哪些情况不适用"
                  @input="editHeader('description', $event)"></textarea></label>
              </div>
              <div v-else class="sf-meta"><strong>{{ meta.name }}</strong><p>{{ meta.description }}</p></div>
            </template>
            <p v-if="scriptType(current) || active.original?.kind === 'SCRIPT'" class="sf-status">
              {{ runtime?.type || '脚本' }} · {{ runtime?.available ? '环境可用' : runtime?.reason || '未确认可用环境' }}
              {{ store.skillCapabilities?.scriptIsolationAvailable === false ? ' · 隔离不可用，无法执行' : '' }} · 编辑和预览不会运行脚本
            </p>
            <textarea v-if="active.text != null && !viewing" ref="editor" v-model="active.text" :readonly="readonly"
              class="sf-code" :aria-label="current + ' 源码'" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
            <SkillFilePreview v-else :file="active" :paths="files.map(file => file.path)" @open="open"/>
          </template>
        </div>
      </div>
      <div class="sf-foot">
        <span v-if="active">{{ sizeLabel(byteCount(active)) }}{{ active.text != null ? ' · UTF-8' : '' }}</span>
        <span>{{ files.length }} 个文件 · {{ sizeLabel(total) }}{{ limits ? ' / ' + sizeLabel(limits.maxSkillBytes) : '' }}</span>
      </div>
      <input ref="upload" type="file" hidden @change="importFiles"/>
    </template>
  </section>
</template>
