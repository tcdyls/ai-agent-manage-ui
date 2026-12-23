<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ChevronDown, ListChecks, Plus, X } from 'lucide-vue-next'
import { integrityLabels } from './approvals'
import { checkpointDraft, checkpointError, getCheckpoint, sameSteps, saveCheckpoint, type Checkpoint } from './checkpoints'
import { notify, store } from './store'
import { taskTime } from './tasks'
import type { Task } from './types'

const props = defineProps<{ task: Task, disabled: boolean }>()
const groups = { completedSteps: '已完成步骤', pendingDecisions: '待决定事项' }
const saved = shallowRef<Checkpoint>()
const draft = ref(checkpointDraft())
const expanded = ref(props.task.errorCode === 'RESUME_FAILED')
const saving = ref(false)
const stale = ref(false)
const error = ref('')
const loading = ref(false)
const inherited = computed(() => !!saved.value?.checkpointTaskId && saved.value.checkpointTaskId !== props.task.id)
const dirty = computed(() => !!saved.value && !sameSteps(saved.value, draft.value))
const problem = computed(() => checkpointError(draft.value))
const empty = computed(() => !draft.value.completedSteps.length && !draft.value.pendingDecisions.length && !draft.value.nextStep)
const writable = computed(() => !props.disabled && !saving.value)
let request = 0

function useSaved() {
  draft.value = checkpointDraft(saved.value)
  stale.value = false
}

// 同会话较早任务的修改可能改变沿用内容。重连时先保留本地编辑，再让用户核对差异。
async function load() {
  if (saving.value) return
  const current = ++request
  loading.value = true
  try {
    const fresh = await getCheckpoint(props.task.agentId, props.task.id)
    if (current !== request) return
    const keepDraft = dirty.value && !sameSteps(fresh, draft.value)
    if (keepDraft && saved.value && !sameSteps(fresh, saved.value)) stale.value = true
    saved.value = fresh
    if (!keepDraft) useSaved()
    error.value = ''
  } catch (cause) {
    if (current === request) error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}

async function save() {
  if (!saved.value || !writable.value || stale.value || problem.value || loading.value) return
  saving.value = true
  const current = ++request
  try {
    // 即使从早期任务沿用，也只向当前任务写入。保存分项不会改变原文字进度。
    const result = await saveCheckpoint(props.task.agentId, props.task.id, draft.value)
    if (current !== request) return
    saved.value = result
    useSaved()
    notify('结构化进度已保存')
  } catch (cause) {
    if (current === request) notify((cause as Error).message, true)
  } finally {
    if (current === request) {
      saving.value = false
      await load()
    }
  }
}

watch([() => store.checkpointRevision, () => props.task.progress, () => props.task.status,
  () => props.task.artifactId], load, { immediate: true })
onBeforeUnmount(() => { request++ })
defineExpose({ load })
</script>

<template>
  <section>
    <template v-if="saved?.progress && !task.progress">
      <p class="tk-tip">沿用先前任务的文字进度</p>
      <p class="td-text">{{ saved.progress }}</p>
    </template>
    <details class="td-checkpoint" :open="expanded" @toggle="expanded = ($event.target as HTMLDetailsElement).open">
      <summary>
        <ListChecks :size="16" />结构化进度
        <small v-if="dirty">未保存</small>
        <small v-else-if="inherited">已沿用</small>
        <small v-else-if="saved?.checkpointTaskId">{{ empty ? '已清空' : '已保存' }}</small>
        <ChevronDown :size="15" />
      </summary>
      <p v-if="error" class="tk-error" role="alert">{{ error }} <button class="btn" @click="load">重试</button></p>
      <p v-else-if="!saved" class="tk-tip">正在读取进度…</p>
      <template v-if="saved">
        <p class="tk-tip" v-if="saved.checkpointTaskId">
          {{ inherited ? '沿用先前任务的步骤' : '当前任务已保存' }} · {{ taskTime(saved.updatedAt!) }}
          <span v-if="inherited" class="cp-source">来源任务 {{ saved.checkpointTaskId }}</span>
        </p>
        <p v-else class="tk-tip">可分项记录工作进展，供本会话后续任务参考。</p>
        <div v-if="stale" class="td-hint" role="alert">
          已保存的步骤有更新，请先核对。本地输入已保留。
          <p v-for="(title, key) in groups" :key="key" class="td-text">{{ title }}　{{ saved[key].join('、') || '无' }}</p>
          <p class="td-text">下一步　{{ saved.nextStep || '无' }}</p>
          <div class="td-actions">
            <button class="btn" @click="useSaved">载入最新进度</button>
            <button class="btn" @click="stale = false">保留我的输入</button>
          </div>
        </div>
        <div v-for="(title, key) in groups" :key="key">
          <div class="cp-heading">
            <strong>{{ title }}</strong><small>{{ draft[key].length }} / 20</small>
            <button class="icon-btn" :aria-label="'添加' + title" :title="'添加' + title"
              :disabled="!writable || draft[key].length >= 20" @click="draft[key].push('')"><Plus :size="16" /></button>
          </div>
          <div v-for="(_, index) in draft[key]" :key="index" class="cp-item">
            <textarea v-model="draft[key][index]" rows="2" maxlength="500" :disabled="!writable"
              :aria-label="title + ' ' + (index + 1)" :placeholder="title + ' ' + (index + 1)" />
            <button class="icon-btn" :aria-label="'移除' + title + ' ' + (index + 1)" :disabled="!writable"
              @click="draft[key].splice(index, 1)"><X :size="14" /></button>
          </div>
        </div>
        <label class="cp-heading"><strong>下一步</strong><small>{{ draft.nextStep.length }} / 2000</small>
          <textarea v-model="draft.nextStep" aria-label="下一步" :disabled="!writable" maxlength="2000" rows="3"
            placeholder="下一次从哪里开始？" />
        </label>
        <p v-if="problem" class="tk-error" role="alert">{{ problem }}</p>
        <p v-else-if="empty && dirty" class="td-hint">保存后将清空分项，后续任务不再沿用更早的步骤。</p>
        <div class="td-actions">
          <button class="btn primary" @click="save"
            :disabled="!writable || loading || !!error || stale || !!problem || (!dirty && !inherited)">
            {{ saving ? '保存中…' : '保存结构化进度' }}
          </button>
          <button class="btn" :disabled="!writable || empty" @click="draft = checkpointDraft()">清空分项</button>
          <button v-if="dirty && !stale" class="btn" :disabled="saving" @click="useSaved">撤销编辑</button>
        </div>
        <p v-for="file in saved.artifacts" :key="file.id" class="tk-tip">{{ file.fileName }} · {{ integrityLabels[file.integrity] }}</p>
      </template>
    </details>
  </section>
</template>
