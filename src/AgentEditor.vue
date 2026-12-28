<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { FolderOpen, ImagePlus, X } from 'lucide-vue-next'
import { api, ApiError } from './api'
import { notify, refreshAgents, store } from './store'
import SkillHistory from './SkillHistory.vue'
import { sources, type DeleteItem } from './skills'
import type { Agent } from './types'

const titles = {
  create: '新增智能体', edit: '编辑智能体', enable: '启用智能体',
  disable: '停用智能体', delete: '删除智能体',
}
const props = defineProps<{ mode: keyof typeof titles, agentId?: string }>()
const emit = defineEmits<{ close: [], created: [agentId: string], task: [agentId: string, id: string] }>()
const dialog = ref<HTMLDialogElement>()
const agent = computed(() => store.agents.find(item => item.id === props.agentId))
const endpoint = '/api/agents/' + encodeURIComponent(props.agentId ?? '')
const form = ref({ name: '', description: '', prompt: '' })
const enabled = ref(true)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const ready = ref(false)
const isForm = computed(() => props.mode === 'create' || props.mode === 'edit')
const canSubmit = computed(() => ready.value && !busy.value && !loading.value &&
  (!isForm.value || (!!form.value.name.trim() && !!form.value.prompt.trim())) &&
  (props.mode !== 'delete' || (preview.value?.activeTaskCount === 0 && !preview.value.activeTaskIds.length)))

interface Impact {
  agentId: string
  name: string
  conversationCount: number
  messageCount: number
  memoryCount: number
  taskCount: number
  monitorRuleCount?: number
  experienceCount?: number
  checkpointCount?: number
  continuationCount?: number
  privateSkillCount?: number
  linkedSkillCount?: number
  publicPreferenceCount?: number
  privateSkills?: DeleteItem[]
  activeTaskCount: number
  activeTaskIds: string[]
  directory: string
  impact: string
  expiresAt: number
}

const preview = ref<Impact>()
const pending = ref(false)
const exporting = ref<DeleteItem>()
// 确认凭据只属于本次预览，不能写入表单、共享状态或浏览器存储。
let deletionToken = ''
let expiryTimer: number | undefined
let disposed = false

function discardPreview() {
  window.clearTimeout(expiryTimer)
  deletionToken = ''
  preview.value = undefined
}

function expire() {
  discardPreview()
  ready.value = false
  error.value = '删除预览已过期，请重新预览影响范围。'
}

async function load(warning = '') {
  ready.value = false
  loading.value = true
  error.value = warning
  discardPreview()
  try {
    if (props.mode === 'edit') {
      const { name, description, prompt } = await api<Agent>(endpoint)
      form.value = { name, description, prompt }
    }
    if (props.mode === 'delete') {
      const { deletionToken: token, ...impact } =
        await api<Impact & { deletionToken: string }>(endpoint + '/deletion-preview', { method: 'POST' })
      if (disposed) return
      if (impact.agentId !== props.agentId || !token || !Array.isArray(impact.activeTaskIds) ||
          ((store.p7 || impact.privateSkillCount != null) && (!impact.privateSkills ||
            impact.privateSkills.length !== impact.privateSkillCount ||
            impact.privateSkills.some(item => item.source === 'LINKED' ? item.mode !== 'UNLINK' || !item.externalPath : item.mode !== 'DELETE_MANAGED')))) {
        throw new Error('无法完整核对删除范围，请重新读取。')
      }
      if (impact.expiresAt <= Date.now()) return expire()
      preview.value = impact
      deletionToken = token
      expiryTimer = window.setTimeout(expire, impact.expiresAt - Date.now())
    }
    ready.value = true
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loading.value = false
  }
}

async function submit() {
  if (!canSubmit.value) return
  busy.value = true
  error.value = ''
  let created: Agent | undefined
  try {
    const body = { ...form.value, name: form.value.name.trim() }
    if (props.mode === 'create') {
      created = await api<Agent>('/api/agents', { method: 'POST', body: { ...body, enabled: enabled.value } })
    } else if (props.mode === 'edit') {
      await api(endpoint, { method: 'PUT', body })
    } else if (props.mode === 'delete') {
      if (!deletionToken || !preview.value || Date.now() >= preview.value.expiresAt) return expire()
      const token = deletionToken
      discardPreview()
      ready.value = false
      await api(endpoint, { method: 'DELETE', token, skillReview: store.p7 === true })
    } else {
      await api(endpoint + '/' + props.mode, { method: 'POST' })
    }
    notify(titles[props.mode] + '成功')
    try {
      await refreshAgents()
      if (created) emit('created', created.id)
    } catch (e) {
      notify('操作已成功，刷新列表失败。' + (e as Error).message, true)
    }
    emit('close')
  } catch (e) {
    if (e instanceof ApiError && e.code === 'SKILL_CLEANUP_PENDING' && e.details.cleanupId && props.mode === 'delete') {
      store.cleanups.set(e.details.cleanupId, props.agentId)
      pending.value = true
      error.value = '专属技能清理未完成，请到 Skills 中心的「待清理」中核对剩余项。'
      notify(error.value,true)
    } else if (e instanceof ApiError && e.status === 409 && props.mode === 'delete') {
      // 后端可能已经撤销旧预览。重新显示范围，绝不自动重发删除。
      await load(e.message + '。请重新核对影响范围。')
    } else {
      error.value = (e as Error).message
    }
  } finally {
    busy.value = false
  }
}

watch(() => store.agentId, () => {
  if (props.mode === 'delete' && !busy.value) emit('close')
})
watch(agent, value => {
  if (props.agentId && !value) emit('close')
})
onMounted(() => {
  dialog.value?.showModal()
  void load()
})
onBeforeUnmount(() => {
  disposed = true
  discardPreview()
  dialog.value?.close()
})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="orbit-editor" aria-labelledby="agent-title"
      @cancel.prevent="!busy && emit('close')">
      <form @submit.prevent="submit">
        <header>
          <h2 id="agent-title">{{ titles[mode] }}</h2>
          <button type="button" class="icon-btn" aria-label="关闭" :disabled="busy" @click="emit('close')"><X :size="18" /></button>
        </header>
        <div class="editor-body">
          <p v-if="loading" role="status">读取中…</p>
          <p v-if="error" class="editor-alert" role="alert">{{ error }}</p>
          <template v-if="isForm && ready">
            <label>智能体名称
              <input v-model="form.name" class="field" maxlength="64" required autofocus autocomplete="off" placeholder="例如，旅行规划师" />
            </label>
            <label>简介 <small>选填</small>
              <input v-model="form.description" class="field" maxlength="512" placeholder="简要说明这个智能体的用途" />
            </label>
            <label>角色提示词
              <textarea v-model="form.prompt" class="field" maxlength="8000" rows="5" required placeholder="描述角色、工作目标和回复要求…" />
            </label>
            <label v-if="mode === 'create'" class="editor-check"><input v-model="enabled" type="checkbox" />创建后启用</label>
            <div class="editor-unsupported">
              <p v-if="store.p5">模型和推理强度可在智能体菜单的“模型设置”中调整。项目在新建会话时绑定。</p>
              <small>以下设置暂未接入</small>
              <div>
                <button type="button" disabled><ImagePlus :size="15" />上传头像</button>
                <button v-if="!store.p5" type="button" disabled><FolderOpen :size="15" />本地项目</button>
                <button v-for="option in (store.p5 ? ['权限模式'] : ['模型', '推理强度', '权限模式'])" :key="option" type="button" disabled>{{ option }}</button>
              </div>
            </div>
          </template>
          <SkillHistory v-else-if="exporting && agentId" :space="{scope:'PRIVATE',agentId}" :exporting="exporting"
            @busy="busy=$event" @back="exporting=undefined"/>
          <template v-else-if="preview">
            <strong>{{ preview.name }}</strong>
            <small>智能体 ID　{{ preview.agentId }}</small>
            <div class="editor-impact">
              <span>会话（含归档） {{ preview.conversationCount }}</span>
              <span>消息 {{ preview.messageCount }}</span>
              <span>记忆 {{ preview.memoryCount }}</span>
              <span>任务 {{ preview.taskCount }}</span>
              <span v-if="preview.monitorRuleCount != null">监控规则 {{ preview.monitorRuleCount }}</span>
              <span v-if="preview.experienceCount != null">长期经验 {{ preview.experienceCount }}</span>
              <span v-if="preview.checkpointCount != null">结构化进度 {{ preview.checkpointCount }}</span>
              <span v-if="preview.continuationCount != null">续接记录 {{ preview.continuationCount }}</span>
              <span v-if="preview.privateSkillCount != null">专属技能 {{ preview.privateSkillCount }}（含关联 {{ preview.linkedSkillCount }}）</span>
              <span v-if="preview.publicPreferenceCount != null">公共技能偏好 {{ preview.publicPreferenceCount }}</span>
              <span>活动任务 {{ preview.activeTaskCount }}</span>
            </div>
            <p>本地目录　{{ preview.directory }}</p>
            <p>{{ preview.impact }}</p>
            <p v-if="preview.monitorRuleCount != null">将隐藏关联监控、事件、建议和通知。已交给其他智能体的材料仍由接收方保留。</p>
            <template v-if="preview.privateSkills">
              <p>将清理专属托管内容、平台保存的历史版本和本助手偏好。关联目录只解除关联，保留原件。公共库、已发布或复制的副本和导出文件不受影响。</p>
              <section v-for="skill in preview.privateSkills" :key="skill.id" class="sk-agent-item">
                <strong>{{ skill.name }} · v{{ skill.version }}</strong>
                <p>{{ sources[skill.source] }} · {{ skill.versionCount }} 个版本 · {{ skill.mode==='UNLINK' ? '解除关联' : '永久删除托管内容' }}</p>
                <p v-if="skill.externalPath">保留原目录　{{ skill.externalPath }}</p>
                <button type="button" class="btn" :disabled="busy" @click="exporting=skill">导出 v{{ skill.version }}（ZIP）</button>
              </section>
            </template>
            <p v-if="preview.activeTaskCount || preview.activeTaskIds.length" class="editor-alert">
              请先在任务看板处理活动任务，再重新预览。
              <button v-for="id in preview.activeTaskIds" :key="id" type="button" class="sk-link" @click="emit('task',preview.agentId,id)">{{ id }}</button>
            </p>
            <small>预览有效至 {{ new Date(preview.expiresAt).toLocaleTimeString() }}</small>
          </template>
          <p v-else-if="mode === 'disable'">停用「{{ agent?.name }}」后，仍可查看历史和编辑资料，暂停新建会话和提交任务。正在运行的监控规则会暂停。</p>
          <p v-else-if="mode === 'enable'">启用「{{ agent?.name }}」后，可以继续创建会话和提交任务。已暂停的规则需在监控中心逐条恢复。</p>
        </div>
        <footer v-if="!exporting">
          <button type="button" class="btn" :disabled="busy" @click="emit('close')">取消</button>
          <button v-if="!loading && !busy && !pending && (!ready || preview?.activeTaskCount || preview?.activeTaskIds.length)" type="button"
            class="btn primary" @click="load()">{{ mode === 'delete' ? '重新预览' : '重试' }}</button>
          <button v-else type="submit" class="btn" :class="mode === 'delete' ? 'danger' : 'primary'" :disabled="!canSubmit">
            {{ busy ? '处理中…' : ({ create: '创建智能体', edit: '保存修改', enable: '确认启用', disable: '确认停用', delete: '确认删除' })[mode] }}
          </button>
        </footer>
      </form>
    </dialog>
  </Teleport>
</template>
