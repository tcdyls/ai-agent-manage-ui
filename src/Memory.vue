<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Brain, Pencil, Plus, Trash2 } from 'lucide-vue-next'
import { api } from './api'
import { notify, store } from './store'

interface Memory {
  id: string
  kind: 'PREFERENCE' | 'DECISION'
  content: string
}

const props = defineProps<{ agentId: string }>()
const agent = computed(() => store.agents.find(item => item.id === props.agentId))
const endpoint = computed(() => '/api/agents/' + encodeURIComponent(props.agentId) + '/memories')
const records = ref<Memory[]>([])
const editor = ref<Memory>()
const removing = ref<Memory>()
const textarea = ref<HTMLTextAreaElement>()
const busy = ref(false)
const error = ref('')
let version = 0

function cancel() {
  editor.value = undefined
  removing.value = undefined
  error.value = ''
}

// 切换智能体时立即清空内容，旧请求不得覆盖新智能体的记忆。
async function reload() {
  const current = ++version
  cancel()
  records.value = []
  if (!props.agentId) {
    busy.value = false
    return
  }
  busy.value = true
  try {
    const result = await api<Memory[]>(endpoint.value)
    if (current === version) records.value = result
  } catch (e) {
    if (current === version) error.value = (e as Error).message
  } finally {
    if (current === version) busy.value = false
  }
}

watch(() => props.agentId, reload, { immediate: true })

async function edit(record?: Memory) {
  editor.value = record ? { ...record } : { id: '', kind: 'PREFERENCE', content: '' }
  await nextTick()
  textarea.value?.focus()
}

async function save() {
  const record = editor.value ?? removing.value
  if (!record || busy.value || !record.content.trim()) return
  const current = version
  const path = endpoint.value + (record.id ? '/' + encodeURIComponent(record.id) : '')
  const method = removing.value ? 'DELETE' : record.id ? 'PUT' : 'POST'
  busy.value = true
  error.value = ''
  try {
    await api(path, {
      method,
      body: removing.value ? undefined : { kind: record.kind, content: record.content.trim() },
    })
    if (current !== version) return
    notify(removing.value ? '已删除记忆' : '已保存记忆')
    // P1 不推送记忆变更，写入成功后读取最新列表。
    await reload()
  } catch (e) {
    if (current === version) error.value = (e as Error).message
  } finally {
    if (current === version) busy.value = false
  }
}
</script>

<template>
  <section class="memory-pane">
    <header>
      <h2><Brain :size="18" />角色记忆</h2>
      <button class="btn" :disabled="!agent || busy || !!editor || !!removing || !!error" @click="edit()"><Plus :size="15" />新增</button>
    </header>
    <p class="memory-hint">只用于「{{ agent?.name }}」的新会话，已有会话可能保留此前的上下文。</p>
    <p v-if="error" class="editor-alert" role="alert">
      {{ error }}
      <button v-if="!editor && !removing" class="btn" @click="reload">重新加载</button>
    </p>
    <form v-if="editor || removing" class="memory-form" @submit.prevent="save">
      <template v-if="editor">
        <label>记忆类型
          <select v-model="editor.kind" class="field">
            <option value="PREFERENCE">偏好</option>
            <option value="DECISION">已确认决定</option>
          </select>
        </label>
        <label>记忆内容
          <textarea ref="textarea" v-model="editor.content" class="field" rows="5" maxlength="4000" required placeholder="只填写希望长期保留的内容" />
        </label>
      </template>
      <template v-else-if="removing">
        <strong>删除这条记忆？</strong>
        <p>{{ removing.content }}</p>
      </template>
      <div class="memory-actions">
        <button type="button" class="btn" :disabled="busy" @click="cancel">取消</button>
        <button type="submit" class="btn" :class="removing ? 'danger' : 'primary'"
          :disabled="busy || (!!editor && !editor.content.trim())">{{ removing ? '确认删除' : '保存记忆' }}</button>
      </div>
    </form>
    <p v-else-if="busy" class="memory-hint" role="status">读取中…</p>
    <p v-else-if="!error && !records.length" class="memory-hint">暂无已确认的记忆。</p>
    <template v-if="!editor && !removing">
      <article v-for="record in records" :key="record.id">
        <div class="memory-actions">
          <small>{{ record.kind === 'DECISION' ? '已确认决定' : '偏好' }}</small>
          <button class="icon-btn" aria-label="编辑记忆" title="编辑记忆" @click="edit(record)"><Pencil :size="15" /></button>
          <button class="icon-btn" aria-label="删除记忆" title="删除记忆" @click="removing = record"><Trash2 :size="15" /></button>
        </div>
        <p>{{ record.content }}</p>
      </article>
    </template>
  </section>
</template>

<style scoped>
.memory-pane { height:100%; min-width:0; overflow:auto; padding:18px 20px; overflow-wrap:anywhere; scrollbar-width:thin }
header, h2, .memory-actions { display:flex; align-items:center; gap:6px }
header { justify-content:space-between; margin-bottom:9px }
header .btn { color:var(--deep); font-size:13px; padding:0 8px }
.memory-hint { font-size:13px; color:var(--muted); line-height:1.75; margin-bottom:14px }
.memory-actions { justify-content:flex-end }
.memory-actions small { margin-right:auto; color:var(--deep) }
.memory-actions .icon-btn { width:28px; height:28px }
article { border-top:1px solid var(--line); padding:12px 0 16px }
article p, .memory-form p { line-height:1.8; white-space:pre-wrap; margin-top:4px }
.memory-form { display:grid; grid-template-columns:minmax(0, 1fr); gap:13px; margin-top:16px }
.memory-form .field { margin-top:5px; width:100% }
.memory-form textarea { resize:vertical; min-height:110px }
.memory-form p { max-height:35dvh; overflow:auto }
</style>
