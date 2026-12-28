import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import { api, ApiError, origin } from './api'
import { canReadModels, loadCatalog, modelState, supportsText } from './models'
import { refreshAuth, showError, store } from './store'

export interface VerificationJob {
  id: string
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'STOPPED' | 'INTERRUPTED'
  errorCode: string | null
  total: number
  completed: number
  items: {
    position: number
    model: string
    status: 'PENDING' | 'RUNNING' | 'AVAILABLE' | 'UNAVAILABLE' | 'TEMPORARILY_UNAVAILABLE' | 'SKIPPED' | 'INTERRUPTED'
    errorCode: string | null
  }[]
}

const key = 'orbit:verification-job:' + origin

export function validCandidates(models: string[]) {
  return models.length > 0 && new Set(models).size === models.length &&
    models.every(id => !!id.trim() && id.length <= 128 && modelState.catalog.some(m => m.model === id && supportsText(m)))
}

// 跟随常驻的设置组件，关闭弹窗不影响作业。仅保存本机实例的作业 ID，不缓存账号或验证结论。
export function useModelBatch() {
  const job = shallowRef<VerificationJob>()
  const jobId = ref('')
  const sending = ref(false)
  const reading = ref(false)
  const error = ref('')
  const storageWarning = ref('')
  const active = computed(() => !!jobId.value && (!job.value || ['QUEUED', 'RUNNING'].includes(job.value.status)))
  const canSubmit = computed(() => store.p6 && canReadModels.value && store.auth?.status !== 'USAGE_LIMIT' &&
    !active.value && !sending.value && !modelState.loading && !modelState.verifying)
  let timer: ReturnType<typeof setTimeout>
  let disposed = false

  function remember(id: string) {
    jobId.value = id
    try {
      if (id) localStorage.setItem(key, id)
      else localStorage.removeItem(key)
    } catch {
      storageWarning.value = '浏览器无法保存作业编号，刷新页面后可能无法恢复。'
    }
  }

  async function update(result: VerificationJob) {
    job.value = result
    if (active.value) {
      if (!disposed && store.p6) timer = setTimeout(read, 2000)
      return
    }
    // 历史作业的成功记录仅用于展示。当前账号的可用性必须由目录重新确认。
    await refreshAuth().catch(showError)
    await loadCatalog()
  }

  async function read() {
    if (!store.p6 || !jobId.value || sending.value || reading.value) return
    clearTimeout(timer)
    reading.value = true
    error.value = ''
    try {
      const result = await api<VerificationJob>('/api/models/verification-jobs/' + encodeURIComponent(jobId.value))
      if (result.id !== jobId.value) throw new Error('返回的作业编号不一致，请重新查询。')
      await update(result)
    } catch (cause) {
      error.value = (cause as Error).message
      if (cause instanceof ApiError && cause.code === 'VERIFICATION_JOB_NOT_FOUND') {
        remember('')
        job.value = undefined
      }
    } finally {
      reading.value = false
    }
  }

  async function submit(models: string[]) {
    if (!canSubmit.value || !validCandidates(models)) return
    sending.value = true
    error.value = ''
    try {
      const result = await api<VerificationJob>('/api/models/verify-batch', { method: 'POST', body: { models } })
      if (!result.id) throw new Error('未收到作业编号，请核对模型目录，切勿重复提交。')
      remember(result.id)
      await update(result)
      return true
    } catch (cause) {
      error.value = (cause as Error).message
      if (cause instanceof ApiError && cause.status === 0) {
        error.value += '。作业可能已受理，请先核对结果，切勿重复提交。'
      }
      await refreshAuth().catch(showError)
      await loadCatalog()
      return false
    } finally {
      sending.value = false
    }
  }

  watch(() => store.p6, enabled => {
    clearTimeout(timer)
    if (!enabled) return
    try {
      jobId.value = localStorage.getItem(key) || jobId.value
    } catch {
      storageWarning.value = '浏览器无法读取上次作业编号。'
    }
    if (jobId.value) void read()
  }, { immediate: true })
  watch(() => store.modelRevision, () => {
    if (active.value && error.value) void read()
  })
  watch(() => !!store.p6 && (active.value || sending.value), value => {
    modelState.batchActive = value
  }, { immediate: true, flush: 'sync' })
  onScopeDispose(() => {
    disposed = true
    clearTimeout(timer)
    modelState.batchActive = false
  })
  return reactive({ job, jobId, active, sending, reading, error, storageWarning, canSubmit, read, submit })
}
