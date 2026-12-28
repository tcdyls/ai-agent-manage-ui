<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { readCleanup } from './skillApi'
import { describe, type Cleanup } from './skills'
import { refreshAgents, refreshSkillViews, store } from './store'

const props = defineProps<{ refresh: () => Promise<void> }>()
const emit = defineEmits<{ busy: [state: boolean] }>()
const current = shallowRef<Cleanup>()
const error = ref('')
const busy = ref(false)
let queued = false
const statuses = { PENDING: '清理未完成', COMPLETED: '已完成清理', PENDING_REVIEW: '待人工核对' }
// 查询或重试期间的跨窗口事件合并为一次只读补查，绝不重试写入。
function finish() {
  busy.value = false
  if (queued) {
    queued = false
    void load()
  }
}
async function load() {
  if (busy.value) { queued = true; return }
  busy.value = true
  error.value = ''
  if (current.value?.status !== 'COMPLETED') current.value = undefined
  try { await props.refresh() }
  catch (cause) { error.value = (cause as Error).message }
  finally { finish() }
}
async function read(id: string, retry = false) {
  if (busy.value || !store.p7 || retry && (current.value?.status !== 'PENDING' || current.value.id !== id)) return
  busy.value = true
  emit('busy',true)
  current.value = undefined
  error.value = ''
  try {
    const data = await readCleanup(id,store.cleanups.get(id),retry)
    if (data.id !== id || (data.agentId ?? undefined) !== store.cleanups.get(id)) throw new Error('清理记录不一致，请重新核对。')
    current.value = data
    if (data.status === 'COMPLETED') {
      store.cleanups.delete(id)
      refreshSkillViews()
      await refreshAgents()
    }
  } catch (cause) { error.value = (cause as Error).message + ' 请先重新核对清单。' }
  finally { emit('busy',false); finish() }
}
watch(() => store.cleanupRevision, load, { immediate:true })
</script>

<template>
  <div class="sk-sheet sk-scroll">
    <div class="sk-inline"><h2>未完成的清理</h2><button class="btn sk-right" :disabled="busy" @click="load">刷新清单</button></div>
    <p v-if="error" class="sk-error" role="alert">{{ error }}</p>
    <p v-if="busy">正在核对…</p>
    <p v-else-if="!error && !store.cleanups.size">当前没有待清理项。</p>
    <div v-for="[id, owner] in store.cleanups" :key="id" class="sk-entry sk-inline">
      <span>{{ owner ? '原智能体 · '+owner : '公共空间' }}　{{ id }}</span>
      <button class="btn sk-right" :disabled="busy" @click="read(id)">核对剩余项</button>
    </div>
    <template v-if="current">
      <h3>{{ statuses[current.status] }} · {{ current.id }}</h3>
      <div class="sk-facts">{{ describe(current.impact) }}{{ '\n剩余托管目录 ' + current.remainingItems + ' 项' }}</div>
      <p v-if="current.status==='PENDING'" class="sk-warn">仅重试原清单内剩余的托管内容，不删除外部原件。
        <button class="btn" :disabled="busy || !store.p7" @click="read(current.id,true)">重试清理</button>
      </p>
    </template>
  </div>
</template>
