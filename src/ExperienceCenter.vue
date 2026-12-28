<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, ExternalLink, RefreshCw, X } from 'lucide-vue-next'
import { ApiError } from './api'
import { notify, store } from './store'
import type { ResourceLink } from './types'
import {
  adoptionChoices, confirmExperience, deleteExperience, experienceDetail, experienceStates,
  listExperiences, sameExperience, saveExperience, type Experience, type ExperiencePage,
} from './experiences'
import './experiences.css'

const emit = defineEmits<{
  task: [agentId: string, conversationId: string, id: string]
  resource: [link: ResourceLink]
}>()
const dialog = ref<HTMLDialogElement>()
const confirmation = ref<HTMLDialogElement>()
const agentId = ref('')
const taskId = ref('')
const agent = computed(() => store.agents.find(item => item.id === agentId.value))
const status = ref<Experience['status'] | ''>('')
const page = ref(1)
const list = shallowRef<ExperiencePage>()
const pageCount = computed(() => Math.max(1, Math.ceil((list.value?.total ?? 0) / 20)))
const detail = shallowRef<Awaited<ReturnType<typeof experienceDetail>>>()
const item = computed(() => detail.value?.item)
const editing = ref(false)
const base = shallowRef<Experience>()
const removing = shallowRef<Experience>()
const form = reactive({ adoption: '' as Experience['adoption'] | '', actualResult: '', conclusion: '' })
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const rejected = ref(false)
const conflict = computed(() => editing.value && (rejected.value || !sameExperience(base.value, item.value)))
const disabled = computed(() => busy.value || loading.value || !!error.value)
const canSave = computed(() => !disabled.value && !detail.value?.problem && !conflict.value &&
  form.adoption && form.actualResult.trim() && form.conclusion.trim())
let version = 0
let pendingRefresh = false

function resetEditor() {
  editing.value = rejected.value = false
  base.value = undefined
  Object.assign(form, { adoption: '', actualResult: '', conclusion: '' })
}
function edit() {
  resetEditor()
  notice.value = ''
  base.value = item.value
  if (base.value) {
    const { adoption, actualResult, conclusion } = base.value
    Object.assign(form, { adoption, actualResult, conclusion })
  }
  editing.value = true
}
// 仅在用户比对了最新内容并主动选择继续后，才将旧输入绑定到新版本。
function keepInput() {
  base.value = item.value
  rejected.value = false
  notice.value = '已保留输入，请核对后再保存草稿。'
}
function close() {
  version++
  confirmation.value?.close()
  dialog.value?.close()
  agentId.value = taskId.value = ''
  detail.value = list.value = removing.value = undefined
  busy.value = loading.value = pendingRefresh = false
  resetEditor()
}
function navigate(id = '', nextPage = 1) {
  resetEditor()
  notice.value = ''
  detail.value = list.value = undefined
  taskId.value = id
  page.value = nextPage
  void load()
}
function open(owner: string, id = '') {
  if (dialog.value?.open) return
  agentId.value = owner
  status.value = ''
  dialog.value?.showModal()
  navigate(id)
}
defineExpose({ open })

async function load() {
  if (!agentId.value) return
  if (busy.value) {
    pendingRefresh = true
    return
  }
  const current = ++version
  loading.value = true
  error.value = ''
  try {
    if (taskId.value) {
      const data = await experienceDetail(agentId.value, taskId.value)
      if (current !== version) return
      const first = !detail.value
      if (!first && !sameExperience(item.value, data.item)) {
        notice.value = data.item ? '记录已更新，请核对最新内容。' : '该经验已删除。'
        confirmation.value?.close()
      }
      detail.value = data
      if (first && !data.item && !data.problem) edit()
    } else {
      const data = await listExperiences(agentId.value, status.value, page.value)
      if (current !== version) return
      list.value = data
      if (page.value > pageCount.value) navigate('', pageCount.value)
    }
  } catch (cause) {
    if (current !== version) return
    if (cause instanceof ApiError && cause.code === 'AGENT_NOT_FOUND') {
      close()
      notify('所属智能体已不可用。', true)
    } else error.value = (cause as Error).message
  } finally {
    if (current === version) loading.value = false
  }
}

watch(() => store.experienceRevision, load)
watch(() => store.monitorRevision, () => {
  if (detail.value?.task.sourceType === 'MONITOR') void load()
})
watch(agent, (next, previous) => {
  if (agentId.value && previous && !next && previous.id === agentId.value) close()
})

function askDelete() {
  removing.value = item.value
  confirmation.value?.showModal()
}

async function write(action: 'save' | 'confirm' | 'delete') {
  if (disabled.value || !detail.value || (action !== 'delete' && detail.value.problem)) return
  const current = ++version
  busy.value = true
  notice.value = ''
  try {
    const record = item.value
    if (action === 'delete') {
      confirmation.value?.close()
      if (!record || !sameExperience(record, removing.value)) throw new Error('记录已变化，请重新核对。')
      await deleteExperience(record)
      if (current !== version) return
      navigate('', page.value)
      notice.value = '已删除经验，来源任务保留。'
      return
    }
    let updated: Experience
    if (action === 'save') {
      if (!form.adoption || conflict.value) return
      updated = await saveExperience(agentId.value, taskId.value, {
        adoption: form.adoption, actualResult: form.actualResult, conclusion: form.conclusion,
      }, base.value)
    } else {
      if (!record || record.status !== 'DRAFT' || editing.value) return
      updated = await confirmExperience(record)
    }
    if (current !== version) return
    detail.value = { ...detail.value, item: updated }
    resetEditor()
    notice.value = action === 'save' ? '草稿已保存，核对并确认后才可供后续任务参考。' : '已确认经验。'
  } catch (cause) {
    if (current !== version) return
    notice.value = (cause as Error).message
    if (cause instanceof ApiError && cause.code === 'EXPERIENCE_VERSION_CONFLICT') rejected.value = true
    // 网络超时后也仅重读服务端状态，不重放保存、确认或删除。
    pendingRefresh = true
  } finally {
    if (current === version) {
      busy.value = false
      if (pendingRefresh) {
        pendingRefresh = false
        void load()
      }
    }
  }
}

function sourceTask() {
  if (!detail.value) return
  const { task } = detail.value
  close()
  emit('task', task.agentId, task.conversationId, task.id)
}
function sourceAdvice() {
  const advice = detail.value?.advice
  if (!advice) return
  close()
  emit('resource', { kind: 'advice', agentId: advice.agentId, id: advice.id })
}
</script>

<template>
  <dialog ref="dialog" class="experience-center" aria-label="经验中心" @cancel.prevent="!busy && close()">
    <header>
      <button v-if="taskId" class="icon-btn" aria-label="返回经验列表" title="返回经验列表" :disabled="busy" @click="navigate('', page)">
        <ArrowLeft :size="18" />
      </button>
      <BookOpen v-else :size="18" />
      <h2>{{ taskId ? '任务经验' : '经验列表' }}</h2>
      <button class="icon-btn" aria-label="刷新经验" title="刷新经验" :disabled="loading || busy" @click="load"><RefreshCw :size="16" /></button>
      <button class="icon-btn" aria-label="关闭经验中心" title="关闭经验中心" :disabled="busy" @click="close"><X :size="18" /></button>
    </header>
    <div class="exp-owner">
      <strong :title="agentId">{{ agent?.name ?? agentId }} · {{ agentId.slice(0, 6) }}</strong>
      <select v-if="!taskId" v-model="status" name="status" aria-label="经验状态" class="field" @change="navigate()">
        <option value="">全部状态</option>
        <option v-for="(label, key) in experienceStates" :key="key" :value="key">{{ label }}</option>
      </select>
    </div>
    <p v-if="error" class="exp-warning" role="alert">{{ error }} 请刷新经验后重试。</p>
    <p v-if="notice" class="exp-notice" role="status">{{ notice }}</p>
    <div v-if="!taskId" class="exp-scroll" :aria-busy="loading">
      <p class="exp-hint">仅已确认的经验可供本智能体后续任务参考。<template v-if="store.p5">普通经验按项目隔离，交接和续接只参考无项目经验。</template>监控经验只用于相同规则及版本的分析。</p>
      <p v-if="!list?.items.length" class="exp-empty">{{ loading ? '正在加载…' : error ? '暂时无法显示经验' : '暂无符合条件的经验' }}</p>
      <button v-for="entry in list?.items" :key="entry.id" class="exp-row" :data-experience-id="entry.id" @click="navigate(entry.sourceTaskId, page)">
        <span>
          <strong>{{ entry.conclusion }}</strong>
          <small>{{ adoptionChoices[entry.adoption] }} · 第 {{ entry.version }} 版 · {{ new Date(entry.updatedAt).toLocaleString() }}</small>
        </span>
        <span class="exp-tag" :data-state="entry.status">{{ experienceStates[entry.status] }}</span>
        <ChevronRight :size="16" />
      </button>
    </div>
    <footer v-if="!taskId">
      <small>共 {{ list?.total ?? '—' }} 条</small>
      <button class="icon-btn" aria-label="上一页" :disabled="page <= 1 || loading" @click="navigate('', page - 1)"><ChevronLeft :size="16" /></button>
      <span>{{ page }} / {{ pageCount }}</span>
      <button class="icon-btn" aria-label="下一页" :disabled="page >= pageCount || loading" @click="navigate('', page + 1)"><ChevronRight :size="16" /></button>
    </footer>
    <template v-else-if="detail">
      <div class="exp-scroll">
        <h3>{{ detail.task.goal }}</h3>
        <p v-if="store.p5 && detail.task.sourceType !== 'MONITOR'">适用范围　{{ detail.task.projectName || (detail.task.projectId ? '原项目' : '无项目') }}</p>
        <div class="exp-links">
          <button :disabled="busy" @click="sourceTask">查看来源任务<ExternalLink :size="13" /></button>
          <button v-if="detail.advice" :disabled="busy" @click="sourceAdvice">查看策略建议<ExternalLink :size="13" /></button>
        </div>
        <p v-if="detail.advice?.status === 'EXPIRED' && !detail.problem" class="exp-hint">这条建议曾经有效，目前已失效。可复盘当时的实际结果。</p>
        <p v-if="detail.problem" class="exp-warning">{{ detail.problem }}</p>
        <section v-if="item && (!editing || conflict)" class="exp-current">
          <div><span class="exp-tag" :data-state="item.status">{{ experienceStates[item.status] }}</span> 第 {{ item.version }} 版</div>
          <small>采纳情况</small><p>{{ adoptionChoices[item.adoption] }}</p>
          <small>实际结果</small><p>{{ item.actualResult }}</p>
          <small>结论</small><p>{{ item.conclusion }}</p>
          <small>更新于 {{ new Date(item.updatedAt).toLocaleString() }}</small>
          <small v-if="item.confirmedAt">确认于 {{ new Date(item.confirmedAt).toLocaleString() }}</small>
        </section>
        <div v-if="conflict" class="exp-conflict" role="alert">
          <p>{{ item ? '记录已变化，请将最新内容与下方输入进行比对。' : '原记录已删除，保留了你的输入。' }}</p>
          <button class="btn" :disabled="disabled || !!detail.problem" @click="keepInput">
            {{ item ? '按最新版本继续编辑' : '重新创建草稿' }}
          </button>
        </div>
        <form v-if="editing" id="experience-edit" class="experience-form" @submit.prevent="write('save')">
          <label>采纳情况
            <select v-model="form.adoption" name="adoption" class="field" :disabled="busy" required>
              <option value="" disabled>请选择采纳情况</option>
              <option v-for="(label, key) in adoptionChoices" :key="key" :value="key">{{ label }}</option>
            </select>
          </label>
          <label>实际结果
            <textarea v-model="form.actualResult" name="actualResult" class="field" rows="4" maxlength="1000" :disabled="busy" required placeholder="执行后实际发生了什么？" />
          </label>
          <label>结论
            <textarea v-model="form.conclusion" name="conclusion" class="field" rows="4" maxlength="1000" :disabled="busy" required placeholder="下次遇到类似情况时，应如何处理？" />
          </label>
          <p class="exp-hint">{{ base?.status === 'CONFIRMED' ? '保存修改后将回到草稿，原内容停止用于新任务，需重新确认。' : '保存后先形成草稿，确认前不会用于其他任务。' }}</p>
        </form>
        <p v-else-if="!item && !detail.problem" class="exp-hint">本任务尚未记录经验。</p>
        <p v-else-if="item?.status === 'DRAFT' && !detail.problem" class="exp-hint">请核对采纳情况、实际结果和结论，确认后可供后续任务参考。</p>
      </div>
      <footer>
        <template v-if="editing">
          <button class="btn" :disabled="busy" @click="resetEditor">取消编辑</button>
          <button class="btn primary" type="submit" form="experience-edit" :disabled="!canSave">保存草稿</button>
        </template>
        <template v-else>
          <button v-if="item" class="btn exp-delete" :disabled="disabled" @click="askDelete">删除经验</button>
          <button v-if="!detail.problem" class="btn" :disabled="disabled" @click="edit">{{ item ? '编辑经验' : '记录经验' }}</button>
          <button v-if="item?.status === 'DRAFT' && !detail.problem" class="btn primary" :disabled="disabled" @click="write('confirm')">确认经验</button>
        </template>
      </footer>
    </template>
    <p v-else-if="loading" class="exp-empty">正在核对来源任务…</p>
  </dialog>
  <dialog ref="confirmation" class="exp-confirm" aria-label="确认删除经验">
    <h2>删除这条经验？</h2>
    <p>{{ detail?.task.goal }} · 第 {{ removing?.version }} 版</p>
    <p>删除后停止向新请求补充这条经验，历史会话、来源任务、建议及产物均保留。</p>
    <footer>
      <button class="btn" autofocus @click="confirmation?.close()">取消</button>
      <button class="btn danger" :disabled="disabled" @click="write('delete')">确认删除</button>
    </footer>
  </dialog>
</template>
