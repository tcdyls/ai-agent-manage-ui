<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { api, ApiError } from './api'
import type { TaskPage } from './types'
import { deleteSkill, deletionPreview, owner } from './skillApi'
import { describe, sources, type Deletion, type SkillItem, type SkillSpace } from './skills'
import SkillHistory from './SkillHistory.vue'
import { refreshSkillViews, store } from './store'

const props = defineProps<{ item: SkillItem, space: SkillSpace, allowed: boolean }>()
const emit = defineEmits<{ done: [text: string], busy: [value: boolean], task: [id: string, owner: string], cleanup: [] }>()
const preview = shallowRef<Deletion>()
const error = ref('')
const pending = ref('')
const busy = ref(false)
const exporting = ref(false)
const linked = props.item.source === 'LINKED'
let timer: number | undefined
onBeforeUnmount(() => clearTimeout(timer))
function expire() {
  preview.value = undefined
  error.value = '预览已过期，请重新核对。'
}
async function load() {
  if (busy.value || !props.allowed) return
  busy.value = true
  clearTimeout(timer)
  error.value = ''
  preview.value = undefined
  try {
    const data = await deletionPreview(props.space, props.item.id)
    if (data.skillId !== props.item.id || data.revision !== props.item.revision ||
        data.mode !== (linked ? 'UNLINK' : 'DELETE_MANAGED') || !data.deletionToken || !Number.isFinite(data.expiresAt) ||
        !Array.isArray(data.activeTaskIds) || (linked && !data.externalPath)) {
      throw new Error('删除范围不完整或已改变，请返回列表核对最新状态。')
    }
    preview.value = data
    timer = window.setTimeout(expire, data.expiresAt - Date.now())
  } catch (cause) { error.value = (cause as Error).message }
  finally { busy.value = false }
}
function lock(value: boolean) {
  busy.value = value
  emit('busy',value)
}
// 公共删除预览只给任务 ID。通过已有全局看板查真实归属，不能轮询各智能体猜测角色头。
async function inspect(id: string) {
  if (busy.value) return
  if (props.space.scope === 'PRIVATE') return emit('task',id,props.space.agentId)
  lock(true)
  error.value = ''
  try {
    for (let page = 1; ; page++) {
      const result = await api<TaskPage>('/api/tasks?status=QUEUED,RUNNING,WAITING_APPROVAL,SAVING,INTERRUPTING,PENDING_REVIEW&page=' + page + '&pageSize=100')
      const found = result.items.find(task => task.taskId === id)
      if (found) {
        lock(false)
        emit('task',id,found.agentId)
        return
      }
      if (!result.items.length || page * result.pageSize >= result.total) break
    }
    error.value = '活动任务已变化，请重新预览。'
  } catch (cause) { error.value = (cause as Error).message }
  finally { lock(false) }
}
async function remove() {
  const data = preview.value
  if (!data || busy.value || !props.allowed || data.activeTaskIds.length) return
  if (data.expiresAt <= Date.now()) return expire()
  busy.value = true
  emit('busy',true)
  clearTimeout(timer)
  preview.value = undefined
  try {
    await deleteSkill(props.space, props.item.id, data.deletionToken)
    emit('done', linked ? '已解除关联，原目录未修改。' : '已删除托管技能与版本。')
  } catch (cause) {
    if (cause instanceof ApiError && cause.code==='SKILL_CLEANUP_PENDING' && cause.details.cleanupId) {
      pending.value = cause.details.cleanupId
      store.cleanups.set(pending.value,owner(props.space))
    }
    error.value = (cause as Error).message + ' 请核对实际清理情况。'
    refreshSkillViews()
  } finally { busy.value = false; emit('busy',false) }
}
void load()
</script>

<template>
  <div class="sk-scroll sk-sheet">
    <h2>{{ linked ? '解除关联' : '删除托管技能' }} · {{ item.name }}</h2>
    <p>{{ sources[item.source] }} · 当前 v{{ item.version }}</p>
    <p v-if="busy">处理中…</p>
    <p v-if="error" role="alert" class="sk-error">{{ error }}</p>
    <button v-if="pending" class="btn" @click="emit('cleanup')">查看未完成清理</button>
    <SkillHistory v-else-if="exporting" :space="space" :exporting="item" @busy="lock" @back="exporting=false"/>
    <template v-else-if="preview">
      <div class="sk-warn">{{ linked ? '仅解除目录关联，保留下列原件。' : '将永久删除平台托管的技能目录。' }} 同时清理平台保存的 {{ preview.versionCount }} 个历史版本。已导出文件和独立副本不受影响。
        <p v-if="preview.externalPath">{{ preview.externalPath }}</p>
      </div>
      <p>{{ describe(preview.impact) }}</p>
      <div class="sk-facts">
        <p>受影响智能体　{{ describe(preview.affectedAgents) || '无' }}</p>
        <p>将恢复使用　{{ describe(preview.fallbacks) || '无' }}</p>
      </div>
      <div v-if="preview.activeTaskIds.length" class="sk-error">
        请先处理活动任务，之后重新预览。
        <div v-for="id in preview.activeTaskIds" :key="id">
          <button class="sk-link" :disabled="busy" @click="inspect(id)">查看任务 {{ id }}</button>
        </div>
      </div>
      <div class="sk-inline">
        <button class="btn" @click="exporting=true">先导出 v{{ item.version }}（ZIP）</button>
        <small>预览有效至 {{ new Date(preview.expiresAt).toLocaleTimeString() }}</small>
        <button v-if="preview.activeTaskIds.length" class="btn" @click="load">重新预览</button>
        <button class="btn danger" :disabled="busy || !allowed || !!preview.activeTaskIds.length" @click="remove">
          {{ linked ? '确认解除关联' : '确认删除技能和历史' }}</button>
      </div>
    </template>
    <button v-else-if="!busy" class="btn" @click="load">重新预览</button>
  </div>
</template>
