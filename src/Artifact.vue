<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { Download, RefreshCw } from 'lucide-vue-next'
import { api, download } from './api'
import { integrityLabels, sameArtifact, type ArtifactInfo } from './approvals'
import { store } from './store'
import './approvals.css'

const props = defineProps<{ agentId: string, taskId: string, artifactId?: string | null }>()
const file = shallowRef<ArtifactInfo>()
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const feedback = ref('')
let request = 0

async function check() {
  const current = ++request
  const { agentId, taskId, artifactId } = props
  loading.value = true
  error.value = feedback.value = ''
  try {
    const items = await api<ArtifactInfo[]>('/api/tasks/' + encodeURIComponent(taskId) + '/artifacts', { agentId })
    if (current !== request) return
    const candidate = items.find(item => item.taskId === taskId && item.agentId === agentId &&
      (!artifactId || item.id === artifactId))
    if (!candidate) {
      file.value = undefined
      if (artifactId || items.length) error.value = '未找到此任务对应的文件，请刷新任务详情。'
      return
    }
    const result = await api<ArtifactInfo>('/api/artifacts/' + encodeURIComponent(candidate.id), { agentId })
    if (current !== request) return
    if (!sameArtifact(candidate, result)) throw new Error('文件与产物记录不一致，已停止下载。')
    file.value = result
  } catch (cause) {
    if (current === request) {
      file.value = undefined
      error.value = (cause as Error).message
    }
  } finally {
    if (current === request) loading.value = false
  }
}

async function save() {
  const item = file.value
  if (loading.value || saving.value || item?.integrity !== 'VERIFIED') return
  const current = request
  saving.value = true
  feedback.value = ''
  try {
    await download('/api/artifacts/' + encodeURIComponent(item.id) + '/download', item.agentId, item.fileName)
    if (current === request) feedback.value = '已发起下载'
  } catch (cause) {
    // 文件可能在核验后、下载前被移动或改动，重新读取完整性，绝不另存错误响应。
    if (current === request) {
      const refreshed = check()
      error.value = (cause as Error).message
      await refreshed
    }
  } finally {
    saving.value = false
  }
}

watch([() => props.agentId, () => props.taskId, () => props.artifactId], () => {
  file.value = undefined
  check()
}, { immediate: true })
watch(() => store.approvalRevision, check)
onBeforeUnmount(() => { request++ })
</script>

<template>
  <div class="ap-file">
    <div class="ap-line">
      <h3>交付文件</h3>
      <button class="icon-btn" aria-label="重新核验" title="重新核验" :disabled="loading || saving" @click="check">
        <RefreshCw :size="14" />
      </button>
    </div>
    <p v-if="loading" role="status">正在核验文件…</p>
    <template v-if="file">
      <strong>{{ file.fileName }}</strong>
      <p :class="file.integrity === 'VERIFIED' ? 'ap-ok' : 'ap-warning'">{{ integrityLabels[file.integrity] }}</p>
      <details>
        <summary>文件信息 · {{ file.sizeBytes }} 字节</summary>
        <p>{{ file.relativePath }}</p>
        <p>SHA-256</p>
        <code>{{ file.sha256 }}</code>
      </details>
      <button class="btn" :disabled="saving || loading || file.integrity !== 'VERIFIED'" @click="save">
        <Download :size="15" />{{ saving ? '下载中…' : '下载文件' }}
      </button>
    </template>
    <p v-else-if="!loading && !error">暂无可下载的文件</p>
    <p v-if="error" role="alert" class="ap-error">{{ error }}</p>
    <p v-else-if="feedback" role="status">{{ feedback }}</p>
  </div>
</template>
