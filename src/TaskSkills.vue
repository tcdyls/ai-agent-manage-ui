<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Puzzle, RefreshCw } from 'lucide-vue-next'
import { executionLabels } from './commands'
import { scriptError, skillExecutions, scriptSucceeded, type SkillExecution } from './skillExecutions'
import { skillRevisionFor, store } from './store'
import { getTaskSkills, skillFailures, taskTime, usageLabels, type TaskSkillUsage } from './tasks'
import type { Task, TaskLink } from './types'

const props = defineProps<{ task: Task, initial?: Promise<TaskSkillUsage> }>()
const emit = defineEmits<{
  approval: [agentId: string, approvalId: string, taskId: string]
  resource: [link: TaskLink]
}>()
const usage = shallowRef<TaskSkillUsage>()
const executions = shallowRef(new Map<string, SkillExecution>())
const loading = ref(false)
const error = ref('')
const trigger = { AUTO: '自动匹配', PICKER: '手动选择', MENTION: '$ 点名', BOTH: '点选和点名' }
const modes = { AUTO: '自动匹配', EXPLICIT: '手动指定', OFF: '已关闭' }
const records = computed(() => usage.value?.items.slice().sort((a, b) => a.round - b.round) ?? [])
let request = 0

async function load() {
  const current = ++request
  const { agentId, id } = props.task
  loading.value = true
  try {
    const result = await (current === 1 && props.initial || getTaskSkills(agentId, id))
    if (current !== request) return
    usage.value = result
    error.value = ''
    // 一个任务可能有多轮脚本。按任务分页查询，仅展示使用记录明确关联的执行。
    const expected = new Set(result.items.flatMap(item => item.executionIds))
    const next = new Map<string, SkillExecution>()
    for (let page = 1; next.size < expected.size; page++) {
      const data = await skillExecutions(agentId, id, page)
      if (current !== request) return
      for (const item of data.items) if (expected.has(item.id)) next.set(item.id, item)
      if (!data.items.length || page * data.pageSize >= data.total) break
    }
    executions.value = next
  } catch (cause) {
    if (current === request) error.value = (cause as Error).message
  } finally {
    if (current === request) loading.value = false
  }
}

function executionName(id: string) {
  const record = executions.value.get(id)
  if (!record) return '查看脚本执行'
  if (record.status === 'SUCCEEDED' && !scriptSucceeded(record)) return '结果待核对'
  return executionLabels[record.status] ?? record.status
}

watch([() => props.task.status, () => props.task.approvalId, () => store.taskSkillRevision, () => skillRevisionFor(props.task.agentId)],
  load, { immediate: true })
onBeforeUnmount(() => { request++ })
defineExpose({ load })
</script>

<template>
  <section class="td-skills" :aria-busy="loading">
    <h3><Puzzle :size="16" />使用的技能
      <button class="icon-btn" aria-label="刷新技能使用记录" :disabled="loading" @click="load"><RefreshCw :size="14" /></button>
    </h3>
    <p v-if="error" class="tk-error" role="alert">{{ error }} <button @click="load">重试</button></p>
    <template v-if="usage">
      <p :class="usage.state === 'FAILED' ? 'tk-error' : 'tk-tip'">
        <template v-if="usage.mode && !['OFF', 'UNRECORDED', 'NOT_APPLICABLE'].includes(usage.state)">{{ modes[usage.mode] }} · </template>
        {{ usageLabels[usage.state] }}
      </p>
      <p v-if="usage.errorCode && !records.some(item => item.errorCode === usage?.errorCode)" class="tk-error">
        {{ skillFailures[usage.errorCode] || scriptError(usage.errorCode) }}
      </p>
      <p v-if="usage.frozenAt" class="tk-tip">版本固定于 {{ taskTime(usage.frozenAt) }}</p>
      <article v-for="item in records" :key="item.round + '/' + item.skillId">
        <div class="record-head">
          <small>第 {{ item.round }} 轮</small>
          <strong>{{ item.name }}</strong>
          <button v-if="item.version && item.sourceAvailable" :disabled="!!error" title="查看当时版本"
            @click="emit('resource', { kind: 'skill', scope: item.scope, agentId: task.agentId, id: item.skillId, version: item.version })">
            v{{ item.version }}
          </button>
          <span v-else-if="item.version">v{{ item.version }}</span>
        </div>
        <p class="tk-tip">{{ item.scope === 'PUBLIC' ? '公共' : '专属' }} · {{ trigger[item.trigger] }} · {{ usageLabels[item.status] }}</p>
        <p v-if="item.loadedAt" class="tk-tip">加载于 {{ taskTime(item.loadedAt) }}</p>
        <p v-if="item.submittedVersion && item.version && item.submittedVersion !== item.version" class="tk-tip">
          提交 v{{ item.submittedVersion }}，执行时使用 v{{ item.version }}
        </p>
        <p v-if="!item.sourceAvailable" class="tk-tip">原版本不可访问</p>
        <p v-if="item.errorCode" class="tk-error">{{ skillFailures[item.errorCode] || scriptError(item.errorCode) }}</p>
        <details v-if="item.references.length">
          <summary>引用文件 · {{ item.references.length }}</summary>
          <p v-for="file in item.references" :key="file">{{ file }}</p>
        </details>
        <div v-if="item.approvalIds.length" class="td-actions">
          <button v-for="(id, index) in item.approvalIds" :key="id" class="btn" :title="id"
            @click="emit('approval', task.agentId, id, task.id)">查看审批{{ item.approvalIds.length > 1 ? ' ' + (index + 1) : '' }}</button>
        </div>
        <div v-for="id in item.executionIds" :key="id" class="td-actions">
          <button class="btn" :title="id" @click="emit('resource', { kind: 'skillExecution', agentId: task.agentId, id })">
            脚本 · {{ executionName(id) }}
          </button>
          <p v-if="executions.get(id)?.errorCode" class="tk-error">{{ scriptError(executions.get(id)!.errorCode!) }}</p>
        </div>
      </article>
    </template>
    <p v-else-if="loading" class="tk-tip">正在读取任务记录…</p>
  </section>
</template>

<style scoped>
h3 button { margin-left:auto }
article { margin-top:12px; padding-left:11px; border-left:2px solid #e9dfd8 }
.record-head { display:flex; align-items:baseline; gap:6px; flex-wrap:wrap }
.record-head small { color:var(--muted) }
.record-head button { color:var(--deep); text-decoration:underline; text-underline-offset:3px }
details { color:var(--sub); font-size:12px; margin-top:7px }
summary { cursor:pointer; color:var(--ink) }
details p { font-family:Consolas,monospace; padding:3px 0 }
</style>
