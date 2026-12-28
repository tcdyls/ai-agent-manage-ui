<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ChevronLeft, ChevronRight } from 'lucide-vue-next'
import { exportSkill, skillDetail, skillDiff, skillHistory, skillVersion, skillVersions } from './skillApi'
import { skillExecutions, type SkillExecution } from './skillExecutions'
import { executionLabels } from './commands'
import { actionNames, actors, describe, origins, type Detail, type SkillChange, type SkillItem, type SkillSpace, type SkillVersion } from './skills'
import { skillRevisionFor, store } from './store'
import { sizeLabel, type DeleteItem, type SkillFile } from './skills'
import { taskTime } from './tasks'
import SkillDiff from './SkillDiff.vue'

const props = defineProps<{ item?: SkillItem, space: SkillSpace, agentId?: string, exporting?: Pick<DeleteItem,'id'|'name'|'version'> }>()
const emit = defineEmits<{
  action: [item: SkillItem, action: 'view' | 'copy' | 'restore' | 'publish' | 'export', version: number]
  task: [id: string], execution: [id: string]
  busy: [state: boolean], back: []
}>()
const files = shallowRef<SkillFile[]>()
const stale = ref(false)
async function download() {
  if (!props.exporting || loading.value || !files.value?.length) return
  loading.value = true
  emit('busy',true)
  error.value = ''
  try {
    await exportSkill(props.space,props.exporting)
    emit('busy',false)
    emit('back')
  } catch (cause) {
    error.value = (cause as Error).message
    emit('busy',false)
  } finally { loading.value = false }
}
const page = ref(1)
const pages = ref(1)
const scripts = ref(false)
const filter = ref('')
const versions = shallowRef<SkillVersion[]>([])
const records = shallowRef<Record<string, Detail>[]>([])
const runs = shallowRef<SkillExecution[]>([])
const error = ref('')
const loading = ref(false)
const changes = shallowRef<SkillChange[]>()
const from = ref(Math.max(1, (props.item?.version ?? 1) - 1))
const to = ref(props.item?.version ?? 1)
const canManage = computed(() => !props.agentId || props.space.scope === 'PRIVATE')
let request = 0
const labels: Record<string, string> = { ...origins, ...actionNames, ...actors, DELETE:'删除', UNLINK:'解除关联', APPLIED:'已生效',
  PENDING_REVIEW:'待人工核对', PREVIEW:'待确认', FAILED:'失败', EXPIRED:'已过期' }
function recordText(record: Record<string, Detail>) {
  const { createdAt, action, actor, name, beforeVersion, afterVersion, status, ...other } = record
  return [typeof createdAt === 'number' && taskTime(createdAt), name, action, actor,
    beforeVersion && 'v'+beforeVersion, afterVersion && '→ v'+afterVersion, status, describe(other)]
    .filter(Boolean).map(v => labels[String(v)] ?? String(v)).join('　')
}
async function load() {
  const id = ++request
  error.value = ''
  loading.value = true
  try {
    const { space, item, agentId } = props
    if (props.exporting) {
      const data = await skillVersion(space,props.exporting.id,props.exporting.version)
      if (data.version !== props.exporting.version || !data.files?.length) throw new Error('未取得指定版本的文件清单。')
      files.value = data.files
      return
    }
    const result = item ? await skillVersions(space, item.id, page.value) :
      scripts.value && agentId ? await skillExecutions(agentId, '', page.value, filter.value) : await skillHistory(space, page.value)
    if (id !== request) return
    pages.value = Math.max(1, Math.ceil(result.total / result.pageSize))
    if (item) versions.value = result.items as SkillVersion[]
    else if (scripts.value) runs.value = result.items as SkillExecution[]
    else records.value = result.items as Record<string, Detail>[]
  } catch (cause) {
    if (id === request) error.value = (cause as Error).message
  } finally { if (id === request) loading.value = false }
}
async function compare() {
  if (!props.item || loading.value) return
  error.value = ''
  loading.value = true
  const a = from.value, b = to.value
  try {
    const result = await skillDiff(props.space, props.item.id, a, b)
    if (from.value === a && to.value === b) changes.value = result.changes
  } catch (cause) { error.value = (cause as Error).message }
  finally { loading.value = false }
}
watch([from,to], () => { changes.value = undefined })
watch([scripts, filter], () => { page.value = 1 })
watch([scripts, page, filter], load, { immediate: true })
watch(() => store.taskSkillRevision, () => { if (scripts.value) void load() })
watch(() => skillRevisionFor(props.agentId), async () => {
  if (props.exporting || scripts.value) return
  if (!props.item) return load()
  // 仅同项版本或修订发生变化才阻断恢复，避免切回窗口、变更其他技能误锁本页。
  try {
    const latest = await skillDetail(props.space, props.item.id)
    if (latest.revision !== props.item.revision || latest.version !== props.item.version) stale.value = true
  } catch (cause) {
    stale.value = true
    error.value = (cause as Error).message
  }
})
</script>

<template>
  <section v-if="exporting" class="sk-sheet sk-scroll sk-export">
    <h3>导出 {{ exporting.name }} · v{{ exporting.version }}</h3>
    <p>ZIP 仅包含所选版本的完整目录，不包含聊天、审批、历史和本机路径。</p>
    <p v-if="error" class="sk-error" role="alert">{{ error }} <button type="button" class="btn" @click="load">重试</button></p>
    <div class="sk-facts">
      <p v-for="file in files" :key="file.path">{{ file.path }}　{{ sizeLabel(file.sizeBytes) }}</p>
    </div>
    <div class="sk-inline">
      <button type="button" class="btn" :disabled="loading" @click="emit('back')">返回</button>
      <button type="button" class="btn primary" :disabled="!files?.length || loading" @click="download">{{ loading ? '处理中…' : '下载完整 ZIP' }}</button>
    </div>
  </section>
  <div v-else class="sk-body">
    <div class="sk-scroll sk-sheet">
      <div v-if="item" class="sk-inline">
        <h2>{{ item.name }}</h2>
        <form v-if="item.version>1" class="sk-inline sk-right" @submit.prevent="compare">
          <label>从 v <input v-model.number="from" class="field sk-number" type="number" min="1" :max="item.version" required></label>
          <label>到 v <input v-model.number="to" class="field sk-number" type="number" min="1" :max="item.version" required></label>
          <button class="btn" :disabled="from===to || loading">比较差异</button>
          <button v-if="changes" type="button" class="btn" @click="changes=undefined">收起</button>
        </form>
      </div>
      <div v-else-if="agentId" class="sk-inline">
        <button class="btn" :class="{primary:!scripts}" @click="scripts=false">专属技能管理记录</button>
        <button class="btn" :class="{primary:scripts}" @click="scripts=true">脚本执行记录</button>
        <select v-if="scripts" v-model="filter" class="field" aria-label="筛选执行状态">
          <option value="">全部状态</option><option v-for="(label,key) in executionLabels" :key="key" :value="key">{{ label }}</option>
        </select>
      </div>
      <p v-if="loading" role="status">正在读取…</p>
      <p v-if="stale" class="sk-warn">目录发生更新，请返回列表重新核对当前版本。</p>
      <p v-if="error" class="sk-error" role="alert">{{ error }} <button class="btn" @click="load">重新读取</button></p>
      <SkillDiff v-if="changes" :changes="changes"/>
      <template v-if="item">
        <section v-for="v in versions" :key="v.version" class="sk-entry">
          <div class="sk-inline">
            <strong>v{{ v.version }}{{ v.version===item.version ? ' · 当前版本' : '' }}</strong>
            <span>{{ origins[v.origin] }}{{ v.restoredFrom ? '自 v'+v.restoredFrom : '' }} · {{ actors[v.actor] }}</span>
            <small>{{ taskTime(v.createdAt) }}</small>
            <button v-if="v.taskId && agentId && space.scope==='PRIVATE'" class="sk-link" @click="emit('task',v.taskId)">来源任务</button>
          </div>
          <p>{{ v.summary }}</p>
          <div class="sk-inline">
            <button class="btn" @click="emit('action',item,'view',v.version)">查看文件</button>
            <button class="btn" @click="emit('action',item,'export',v.version)">导出 ZIP</button>
            <button class="btn" :disabled="stale || !store.p7" @click="emit('action',item,'copy',v.version)">复制到智能体</button>
            <button v-if="space.scope==='PRIVATE'" class="btn" :disabled="stale || !store.p7" @click="emit('action',item,'publish',v.version)">发布为公共</button>
            <button v-if="canManage && v.version!==item.version" class="sk-link" :disabled="stale || !store.p7" @click="emit('action',item,'restore',v.version)">恢复此版本</button>
          </div>
        </section>
      </template>
      <template v-else-if="scripts">
        <div v-for="run in runs" :key="run.id" class="sk-entry sk-inline">
          <strong>{{ executionLabels[run.status] || run.status }}</strong><span>{{ run.skillId }} · v{{ run.skillVersion }}</span>
          <span>{{ run.startedAt ? taskTime(run.startedAt) : '尚未开始' }}</span>
          <button class="sk-link" @click="emit('task',run.taskId)">来源任务</button>
          <button class="btn sk-right" @click="emit('execution',run.id)">查看执行</button>
        </div>
      </template>
      <template v-else>
        <div v-for="(record,index) in records" :key="index" class="sk-entry">{{ recordText(record) }}</div>
      </template>
      <p v-if="!loading && !error && !(item ? versions : scripts ? runs : records).length" class="empty">暂无记录</p>
    </div>
    <div class="sk-foot">
      <button class="icon-btn" aria-label="上一页" :disabled="page<=1 || loading" @click="page--"><ChevronLeft :size="16"/></button>
      {{ page }} / {{ pages }}
      <button class="icon-btn" aria-label="下一页" :disabled="page>=pages || loading" @click="page++"><ChevronRight :size="16"/></button>
    </div>
  </div>
</template>
