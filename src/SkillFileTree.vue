<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ChevronDown, File, FileCode2, FilePlus2, Folder, FolderPlus, Pencil, Trash2, Upload, X } from 'lucide-vue-next'
import { entry, manifestError, modified, pathError, type DraftFile } from './skillFiles'

const props = defineProps<{ files: DraftFile[], current: string, readonly: boolean }>()
const emit = defineEmits<{
  open: [path: string]
  change: [files: DraftFile[], path: string]
  upload: [folder: string]
}>()
const folded = ref(new Set<string>())
const folder = ref('')
const input = ref<HTMLInputElement>()
const name = ref('')
const filename = ref('')
const error = ref('')
const verbs = { create: '新建文件', folder: '新建目录', rename: '重命名', remove: '删除' }
const operation = ref<{ kind: keyof typeof verbs, path: string }>()
const affected = computed(() => props.files.filter(file =>
  file.path === operation.value?.path || file.path.startsWith(operation.value?.path + '/')))

// 目录由文件清单推导，创建目录时同时指定首个文件，避免保存后出现空目录丢失。
const rows = computed(() => {
  const paths = new Map<string, DraftFile | undefined>()
  for (const file of props.files) {
    const parts = file.path.split('/')
    parts.pop()
    while (parts.length) {
      paths.set(parts.join('/'), undefined)
      parts.pop()
    }
    paths.set(file.path, file)
  }
  return [...paths].sort(([a], [b]) => {
    if (a === entry || b === entry) return a === entry ? -1 : 1
    const first = a.split('/'), second = b.split('/')
    for (let i = 0; i < Math.min(first.length, second.length); i++) {
      if (first[i] !== second[i]) return first[i].localeCompare(second[i], 'zh-CN', { numeric: true })
    }
    return first.length - second.length
  }).filter(([path]) => ![...folded.value].some(dir => path.startsWith(dir + '/')))
    .map(([path, file]) => ({ path, file, label: path.split('/').at(-1), depth: path.split('/').length - 1 }))
})

function choose(path: string, file?: DraftFile) {
  folder.value = file ? path.split('/').slice(0, -1).join('/') : path
  if (file) emit('open', path)
  else if (!folded.value.delete(path)) folded.value.add(path)
}

function start(kind: keyof typeof verbs, path = '') {
  error.value = ''
  operation.value = { kind, path }
  name.value = path || (folder.value ? folder.value + '/' : '')
  filename.value = ''
  nextTick(() => input.value?.focus())
}
function uploadFirst() {
  error.value = pathError(name.value)
  if (error.value) return
  operation.value = undefined
  emit('upload', name.value)
}
function apply() {
  const action = operation.value
  if (!action) return
  let files = props.files.slice()
  let next = props.current
  if (action.kind === 'remove') {
    files = files.filter(file => !affected.value.includes(file))
    if (!files.some(file => file.path === next)) next = entry
  } else if (action.kind === 'rename') {
    const renamed = (path: string) => name.value + path.slice(action.path.length)
    files = files.map(file => affected.value.includes(file) ? { ...file, path: renamed(file.path) } : file)
    if (affected.value.some(file => file.path === next)) next = renamed(next)
  } else {
    next = name.value + (action.kind === 'folder' ? '/' + filename.value : '')
    files.push({ path: next, text: '' })
  }
  error.value = manifestError(files)
  if (error.value) return
  operation.value = undefined
  folder.value = next.split('/').slice(0, -1).join('/')
  for (const dir of folded.value) if (next.startsWith(dir + '/')) folded.value.delete(dir)
  emit('change', files, next)
}
</script>

<template>
  <aside class="sf-tree" aria-label="技能文件树">
    <div class="sf-tree-tools">
      <strong>文件 · {{ files.length }}</strong>
      <template v-if="!readonly">
        <button type="button" class="icon-btn" title="新建文件" aria-label="新建文件" @click="start('create')"><FilePlus2 :size="16"/></button>
        <button type="button" class="icon-btn" title="新建目录" aria-label="新建目录" @click="start('folder')"><FolderPlus :size="16"/></button>
        <button type="button" class="icon-btn" title="添加附件" aria-label="添加附件" @click="emit('upload', folder)"><Upload :size="16"/></button>
      </template>
    </div>
    <button v-if="folder && !readonly" type="button" class="sf-folder" title="切回根目录" @click="folder = ''">
      添加到 /{{ folder }}<X :size="13"/>
    </button>
    <form v-if="operation" class="sf-tree-form" @submit.prevent="apply" @keydown.esc.stop.prevent="operation = undefined">
      <strong>{{ verbs[operation.kind] }}</strong>
      <p v-if="operation.kind === 'remove'">从草稿中移除 {{ operation.path }}（{{ affected.length }} 个文件）？</p>
      <template v-else>
        <input ref="input" v-model="name" required class="field" aria-label="相对路径" autocomplete="off" placeholder="相对路径，如 references/示例.md"/>
        <div v-if="operation.kind === 'folder'" class="sf-presets">
          <button v-for="dir in ['references', 'assets', 'scripts']" :key="dir" type="button" @click="name = dir">{{ dir }}</button>
        </div>
        <template v-if="operation.kind === 'folder'">
          <input v-model="filename" class="field" required aria-label="首个文件名" placeholder="首个文件名，如 说明.md"/>
          <button type="button" class="btn" @click="uploadFirst"><Upload :size="14"/>或从本机添加附件</button>
        </template>
      </template>
      <small v-if="error" role="alert">{{ error }}</small>
      <div><button type="button" class="btn" @click="operation = undefined">取消</button>
        <button type="submit" class="btn" :class="operation.kind === 'remove' ? 'danger' : 'primary'">确认</button>
      </div>
    </form>
    <div v-for="row in rows" :key="row.path" class="sf-tree-row" :class="{ 'sf-selected': current === row.path }"
      :style="{ paddingLeft: 5 + Math.min(5, row.depth) * 13 + 'px' }">
      <button type="button" :title="row.path" :aria-label="row.label" :aria-expanded="row.file ? undefined : !folded.has(row.path)"
        :aria-current="current === row.path" @click="choose(row.path, row.file)">
        <template v-if="!row.file"><ChevronDown :size="12"/><Folder :size="15"/></template>
        <FileCode2 v-else-if="row.path === entry || row.path.startsWith('scripts/')" :size="15"/>
        <File v-else :size="15"/>
        <span>{{ row.label }}</span><i v-if="row.file && modified(row.file)" title="待保存"></i>
      </button>
      <template v-if="!readonly && row.path !== entry">
        <button type="button" class="icon-btn" title="重命名" :aria-label="'重命名 ' + row.path" @click="start('rename', row.path)"><Pencil :size="13"/></button>
        <button type="button" class="icon-btn" title="删除" :aria-label="'删除 ' + row.path" @click="start('remove', row.path)"><Trash2 :size="13"/></button>
      </template>
    </div>
  </aside>
</template>
