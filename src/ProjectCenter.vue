<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ChevronRight, File, Folder, FolderOpen, Plus, RefreshCw, X } from 'lucide-vue-next'
import { api, ApiError } from './api'
import { getProject, listDirectory, projectError, projectPath, type Directory, type Project } from './projects'
import { refreshAgents, refreshProjects, store } from './store'

const dialog = ref<HTMLDialogElement>()
const mode = ref<'list' | 'browse' | 'create' | 'rename' | 'remove'>('list')
const titles = { list: '本机项目', browse: '浏览目录', create: '添加项目', rename: '重命名项目', remove: '移除项目' }
const selected = shallowRef<Project>()
const title = ref('')
const rootPath = ref('')
const path = ref('')
const entries = shallowRef<Directory>()
const busy = ref(false)
const loading = ref(false)
const error = ref('')
const note = ref('')
const crumbs = computed(() => path.value.split('/').filter(Boolean))
const problem = computed(() => projectError(title.value, mode.value === 'create' ? rootPath.value : undefined))
let request = 0

function show(view: typeof mode.value, item?: Project) {
  request++
  mode.value = view
  selected.value = item
  title.value = item?.name ?? ''
  rootPath.value = path.value = error.value = note.value = ''
  loading.value = false
  entries.value = undefined
  if (view === 'create' || view === 'rename') nextTick(() => dialog.value?.querySelector('input')?.focus())
}
function open() {
  show('list')
  dialog.value?.showModal()
  void refreshProjects()
}
defineExpose({ open })

async function browse(project: Project, folder = '') {
  if (mode.value !== 'browse') show('browse', project)
  const current = ++request
  error.value = ''
  loading.value = true
  entries.value = undefined
  path.value = folder
  try {
    // 每次重新核对目录身份。即使原路径出现同名文件夹，也不能替换已绑定的项目。
    const latest = await getProject(project.id)
    if (current !== request) return
    selected.value = latest
    if (!latest.available) throw new Error('项目目录不可用，请检查原目录或访问权限。')
    const result = await listDirectory(latest.id, folder)
    if (current === request) entries.value = result
  } catch (cause) {
    if (current === request) error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}
watch(() => store.projectRevision, () => {
  if (!dialog.value?.open || busy.value || !selected.value) return
  const item = store.projects.find(p => p.id === selected.value?.id)
  if (!item || store.projectError) {
    show('list')
    note.value = '项目状态已变化，请重新核对。'
  } else if (mode.value === 'browse') {
    void browse(item, path.value)
  } else if (item.name !== selected.value.name) {
    show('list')
    note.value = '项目名称已变化，请重新选择。'
  }
})

async function submit() {
  if (busy.value || (mode.value !== 'remove' && problem.value)) return
  const current = selected.value
  const name = title.value.trim()
  busy.value = true
  error.value = ''
  try {
    if (mode.value === 'create') {
      await api('/api/projects', { method: 'POST', body: { name, rootPath: rootPath.value.trim() } })
    } else if (current && mode.value === 'rename') {
      await api(projectPath(current.id), { method: 'PUT', body: { name } })
    } else if (current && mode.value === 'remove') {
      await api(projectPath(current.id), { method: 'DELETE' })
    } else return
    const message = mode.value === 'remove' ? '已移除登记，保留本机文件和历史会话。'
      : mode.value === 'rename' ? '已更新名称。' : '已登记。新建会话时可选择这个项目。'
    show('list')
    note.value = message
    await refreshProjects()
    await refreshAgents(true)
    store.revision++
  } catch (cause) {
    error.value = cause instanceof ApiError && cause.code === 'ACTIVE_TASKS'
      ? '项目还有活动或待核对任务，请先到任务看板处理。' : (cause as Error).message
    if (cause instanceof ApiError && [0, 404, 409].includes(cause.status)) await refreshProjects()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <dialog ref="dialog" class="projects" aria-label="本机项目" @close="show('list')" @cancel="busy && $event.preventDefault()">
    <header>
      <FolderOpen v-if="mode === 'list'" :size="19" />
      <button v-else class="icon-btn" aria-label="返回项目列表" :disabled="busy" @click="show('list')"><ArrowLeft :size="17" /></button>
      <h2>{{ titles[mode] }}</h2>
      <button v-if="mode === 'list' || mode === 'browse'" class="icon-btn" aria-label="刷新项目" :disabled="busy || loading"
        @click="refreshProjects"><RefreshCw :size="16" /></button>
      <button class="icon-btn" aria-label="关闭项目管理" :disabled="busy" @click="dialog?.close()"><X :size="18" /></button>
    </header>
    <div class="project-body">
      <p v-if="error || store.projectError" class="warning" role="alert">{{ error || store.projectError }}</p>
      <p v-if="note" role="status">{{ note }}</p>
      <template v-if="mode === 'list'">
        <div class="intro">
          <p>每个会话固定使用一个项目。切换项目时，请打开对应会话或新建会话。</p>
          <button class="btn primary" :disabled="busy" @click="show('create')"><Plus :size="15" />添加项目</button>
        </div>
        <p v-if="!store.projects.length && !store.projectError" class="blank">还没有登记本机项目</p>
        <article v-for="p in store.projects" :key="p.id">
          <strong>{{ p.name }}</strong><small :class="{ warning: !p.available }">{{ p.available ? '可用' : '目录不可用' }}</small>
          <p>{{ p.rootPath }}</p>
          <p v-if="!p.available">请检查目录是否移动、被替换或失去访问权限。可保留历史或移除后重新登记。</p>
          <div class="row">
            <button class="btn" :disabled="!p.available || busy" @click="browse(p)"><Folder :size="14" />浏览目录</button>
            <button class="btn" :disabled="busy" @click="show('rename', p)">重命名</button>
            <button class="btn remove" :disabled="busy" @click="show('remove', p)">移除</button>
          </div>
        </article>
      </template>
      <template v-else-if="mode === 'browse' && selected">
        <h3>{{ selected.name }}</h3>
        <p>{{ selected.rootPath }}</p>
        <nav class="row" aria-label="项目路径">
          <button @click="browse(selected)">根目录</button>
          <template v-for="(name, index) in crumbs" :key="index">
            <ChevronRight :size="13" /><button @click="browse(selected, crumbs.slice(0, index + 1).join('/'))">{{ name }}</button>
          </template>
        </nav>
        <p v-if="loading" role="status">正在读取目录…</p>
        <p v-if="entries?.truncated" class="warning">仅展示部分条目</p>
        <p v-if="entries && !entries.items.length" class="blank">此目录没有可见条目</p>
        <template v-for="item in entries?.items" :key="item.path">
          <button v-if="item.directory" class="entry" @click="browse(selected, item.path)">
            <Folder :size="16" /><span>{{ item.path.split('/').at(-1) }}</span><ChevronRight :size="14" />
          </button>
          <div v-else class="entry">
            <File :size="16" /><span>{{ item.path.split('/').at(-1) }}</span><small>{{ item.sizeBytes.toLocaleString() }} 字节</small>
          </div>
        </template>
        <p>这里只列出目录和文件名。模型能否读取具体文件，由本机服务核对。</p>
      </template>
      <form v-else @submit.prevent="submit">
        <template v-if="mode === 'remove'">
          <h3>确认移除「{{ selected?.name }}」？</h3>
          <p>{{ selected?.rootPath }}</p>
          <p class="warning">只解除登记，保留目录、源文件和历史会话。重新登记后需新建会话，无法接管原会话。</p>
        </template>
        <template v-else>
          <label>项目名称<input v-model="title" class="field" maxlength="120" required :disabled="busy" autocomplete="off" /></label>
          <template v-if="mode === 'create'">
            <label>项目目录<input v-model="rootPath" class="field" maxlength="2048" required autocomplete="off"
              placeholder="D:\Work\demo" :disabled="busy" /></label>
            <p>填写后端所在 Windows 电脑上已存在的绝对目录。请选择允许提供给当前授权模型的项目。</p>
            <p class="warning">绑定后，模型可按需读取允许访问的代码，读取内容可能发送给模型。不会自动发送整个目录。修改文件和执行命令均需单独审批。</p>
          </template>
          <p v-else>目录保持不变　{{ selected?.rootPath }}</p>
          <p v-if="problem && title && (mode !== 'create' || rootPath)" class="warning">{{ problem }}</p>
        </template>
        <footer>
          <button type="button" class="btn" :disabled="busy" @click="show('list')">取消</button>
          <button type="submit" class="btn" :class="mode === 'remove' ? 'danger' : 'primary'"
            :disabled="busy || (mode !== 'remove' && !!problem)">
            {{ mode === 'remove' ? '确认移除' : mode === 'rename' ? '保存名称' : '登记项目' }}
          </button>
        </footer>
      </form>
    </div>
  </dialog>
</template>

<style scoped>
.projects { border:0; padding:0; border-radius:18px; color:var(--ink); width:min(580px,94vw); max-height:88dvh; overflow:hidden; box-shadow:0 12px 60px #24251d30 }
.projects[open] { display:flex; flex-direction:column }
.projects::backdrop { background:#20221f52; backdrop-filter:blur(2px) }
header,footer,.intro,.row,.entry { display:flex; align-items:center; gap:8px }
header { padding:14px 18px; border-bottom:1px solid var(--line) }
h2 { margin-right:auto }
.project-body { min-height:0; overflow:auto; padding:18px 22px 22px; font-size:13px; overflow-wrap:anywhere }
p { color:var(--sub); line-height:1.75; margin:5px 0 }
.intro { gap:20px; justify-content:space-between }
.blank { text-align:center; padding:40px 8px }
.warning,p[role=status] { background:#fff3e9; border-radius:8px; padding:9px 12px; color:#934219 }
p[role=status] { color:var(--green); background:#effaf4 }
article { padding:16px 0 0; border-top:1px solid var(--line); margin-top:15px }
article strong { font-size:15px }
article small { margin-left:10px; color:var(--green); padding:2px 7px; background:var(--tint); border-radius:6px }
.row { margin-top:12px; flex-wrap:wrap }
.row .btn { height:33px; padding:0 11px }
.remove { color:#ac3829; margin-left:auto }
nav { padding-bottom:9px; color:var(--deep) }
nav button, .entry span { min-width:0; overflow-wrap:anywhere }
.entry { gap:11px; border-top:1px solid var(--line); padding:10px 5px; width:100%; text-align:left; border-radius:0 }
.entry span { flex:1 }
.entry small { color:var(--sub) }
button.entry:hover { background:var(--tint) }
label { display:grid; gap:6px; margin-bottom:16px }
footer { justify-content:flex-end; margin-top:22px }
@media(max-width:520px) { .project-body { padding:14px } .intro { align-items:flex-start; flex-direction:column; gap:8px } }
</style>
