<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ApiError } from './api'
import { store, refreshSkillViews } from './store'
import { actionNames, describe, previewIssue, type SkillAction, type SkillItem, type SkillPreviewData, type SkillSpace, type SkillTarget } from './skills'
import { previewResult, previewSkill } from './skillApi'
import SkillDiff from './SkillDiff.vue'

const props = defineProps<{ action: SkillAction, space: SkillSpace, item?: SkillItem, allowed: boolean }>()
const emit = defineEmits<{ back: [], busy: [value: boolean], done: [text: string], locate: [path?: string, line?: number], conflict: [] }>()
const form = ref({ ...props.action })
const preview = shallowRef<SkillPreviewData>()
const error = ref('')
const location = ref<ApiError['details']>()
const submitting = ref(false)
const expired = ref(false)
const verifying = ref(false)
const blocked = ref(false)
const agents = computed(() => store.agents.filter(a => a.id !== props.item?.agentId))
const editing = computed(() => form.value.action === 'CREATE' || form.value.action === 'EDIT')
const external = computed(() => preview.value?.impact.writeBack === true ||
  (props.item?.source === 'LINKED' && ['EDIT','RESTORE'].includes(form.value.action)))
const path = computed(() => preview.value?.target.externalPath)
const missingTarget = computed(() => {
  const request = form.value
  return request.action === 'COPY' && !agents.value.some(a => a.id === request.targetAgentId)
})
const title = computed(() => form.value.action === 'SET_ENABLED' ?
  (form.value.enabled ? '启用' : '停用') + (props.space.scope === 'PUBLIC' ? '公共技能' : '专属技能') : actionNames[form.value.action])
let timer: number | undefined
onBeforeUnmount(() => clearTimeout(timer))

function targetName(target: SkillTarget) {
  const name = store.agents.find(a => a.id === target.agentId)?.name
  return [target.scope === 'PUBLIC' ? '公共空间' : '专属空间 · ' + (name || target.agentId || '未知'),
    target.name, target.version ? 'v' + target.version : ''].filter(Boolean).join(' / ')
}
function failed(cause: unknown) {
  error.value = (cause as Error).message
  if (cause instanceof ApiError) {
    location.value = cause.details
    if (cause.code === 'SKILL_WRITE_UNCERTAIN') {
      blocked.value = true
      error.value = '原件写入结果不确定，请先人工核对原件。' + cause.message
    }
    if (cause.status === 409 && !['SKILL_NAME_CONFLICT','SKILL_ROOT_CONFLICT'].includes(cause.code)) {
      blocked.value = true
      refreshSkillViews()
      emit('conflict')
    }
  }
}
async function check() {
  if (submitting.value || !props.allowed || missingTarget.value) return
  clearTimeout(timer)
  error.value = ''
  location.value = undefined
  expired.value = blocked.value = false
  submitting.value = true
  preview.value = undefined
  emit('busy', true)
  try {
    const data = await previewSkill(props.space, form.value)
    const issue = previewIssue(props.space,form.value,data,props.item)
    if (issue) throw new Error(issue)
    preview.value = data
    timer = window.setTimeout(() => { expired.value = true }, data.expiresAt - Date.now())
  } catch (cause) { failed(cause) }
  finally { submitting.value = false; emit('busy', false) }
}
// 不确定时保留原预览号，只允许读取此次提交的结果。
async function apply(queryOnly = false) {
  const data = preview.value
  if (!data || submitting.value || (!queryOnly && (verifying.value || missingTarget.value || !props.allowed || blocked.value || data.blockingErrors.length))) return
  if (!queryOnly && Date.now() >= data.expiresAt) { expired.value = true; return }
  submitting.value = true
  emit('busy', true)
  error.value = ''
  try {
    const result = await previewResult(props.space, data.previewId, !queryOnly)
    if (result.status === 'APPLIED') {
      emit('done', title.value + '成功' + (result.item ? ' · ' + result.item.name + ' v' + result.item.version : ''))
      return
    }
    verifying.value = !result.status || result.status === 'PREVIEW' || result.status === 'PENDING_REVIEW'
    blocked.value = true
    error.value = result.status === 'PENDING_REVIEW' ? '结果待人工核对，请检查原件和管理记录，勿重复操作。'
      : result.status === 'EXPIRED' ? '预览已失效，请返回重新预览。' : result.status === 'FAILED'
        ? '变更失败，请核对最新内容。' + (result.errorCode || '') : '尚未查到最终结果，请稍后核对。'
    refreshSkillViews()
  } catch (cause) {
    if (cause instanceof ApiError && cause.code === 'SKILL_WRITE_UNCERTAIN') {
      blocked.value = verifying.value = true
      error.value = '写回结果待人工核对。请检查关联原件和管理记录，切勿重提本次修改。' + cause.message
      refreshSkillViews()
      return
    }
    if (queryOnly || cause instanceof ApiError && (!cause.status || cause.status >= 500)) {
      verifying.value = true
      error.value = '提交结果未确认。请查询原操作，勿重复提交。' + (cause as Error).message
      if (!queryOnly) {
        submitting.value = false
        return await apply(true)
      }
    } else {
      blocked.value = true
      failed(cause)
    }
  } finally { submitting.value = false; emit('busy', false) }
}
if (!['COPY','PUBLISH','RELINK'].includes(props.action.action)) void check()
</script>

<template>
  <div class="sk-body">
    <div class="sk-sheet sk-scroll">
      <h2>{{ title }}{{ item ? ' · ' + item.name : '' }}</h2>
      <form v-if="!preview" class="sk-inline" :inert="submitting" @submit.prevent="check">
        <template v-if="form.action==='COPY' || form.action==='PUBLISH'">
          <span>从 v{{ form.fromVersion }} 创建独立副本</span>
          <label v-if="form.action==='COPY'">目标智能体
            <select v-model="form.targetAgentId" class="field" required>
              <option :value="null" disabled>请选择</option>
              <option v-for="a in agents" :key="a.id" :value="a.id">{{ a.name }}{{ !a.enabled ? '（停用）' : '' }} · {{ a.id }}</option>
            </select>
          </label>
          <label>新名称 <input v-model="form.targetName" class="field" required></label>
          <label><input v-model="form.enabled" type="checkbox"> 创建后启用</label>
        </template>
        <label v-if="form.action==='RELINK'">新目录 <input v-model="form.rootPath" required class="field" placeholder="本机完整路径"></label>
        <button type="submit" class="btn primary" :disabled="submitting || !allowed || blocked || missingTarget">{{ submitting ? '正在生成预览…' : '预览变更' }}</button>
      </form>
      <p v-if="error" class="sk-error" role="alert">{{ error }} {{ location?.field }} {{ location?.path }} {{ location?.line ? '第 ' + location.line + ' 行' : '' }}
        <button v-if="editing && (location?.path || location?.line)" class="btn" @click="emit('locate', location.path, location.line)">定位问题</button>
      </p>
      <template v-if="preview">
        <p v-if="missingTarget" class="sk-error">复制目标已移除，请重新选择智能体。</p>
        <div class="sk-facts">
          <span v-if="preview.source">来源　{{ targetName(preview.source) }}　{{ preview.source.externalPath }}</span>
          <strong>目标　{{ targetName(preview.target) }}　{{ preview.target.externalPath }}</strong>
          <span v-if="'enabled' in form">确认后{{ form.enabled ? '启用' : '停用' }}</span>
          <span v-if="form.action==='RESTORE'">以 v{{ form.fromVersion }} 的内容创建新版本，保留历史。</span>
          <span>{{ describe(preview.impact) }}</span>
        </div>
        <p v-if="external" class="sk-warn">确认后将直接写回本机原文件，包含下列修改与删除。{{ path || '无法核实原件路径，已阻止确认。' }}</p>
        <p v-else-if="form.action==='RELINK'" class="sk-warn">将关联新的真实目录，保留旧目录原件。后续保存会写回新目录。</p>
        <p v-else-if="preview.target.scope==='PUBLIC'" class="sk-warn">此操作影响公共空间，可能改变其他智能体可以使用的技能。</p>
        <p v-if="preview.warnings?.length" class="sk-warn">{{ describe(preview.warnings) }}</p>
        <p v-if="preview.blockingErrors.length" class="sk-error" role="alert">{{ describe(preview.blockingErrors) }}</p>
        <SkillDiff :changes="preview.changes"/>
      </template>
    </div>
    <div class="sk-foot">
      <span v-if="preview && !verifying" class="sk-muted">{{ expired ? '预览已过期' : '有效至 ' + new Date(preview.expiresAt).toLocaleTimeString() }}</span>
      <button class="btn" :disabled="submitting" @click="emit('back')">{{ editing ? '返回编辑' : '返回' }}</button>
      <button v-if="preview && !verifying && !blocked && ['COPY','PUBLISH','RELINK'].includes(form.action)" class="btn"
        :disabled="submitting" @click="preview=undefined; expired=false; error=''">调整目标</button>
      <button v-if="verifying" class="btn" :disabled="submitting" @click="apply(true)">查询结果</button>
      <button v-else-if="expired" class="btn" :disabled="submitting || blocked || !allowed" @click="check">重新预览</button>
      <button v-else-if="preview" class="btn" :class="external ? 'danger' : 'primary'"
        :disabled="submitting || blocked || !allowed || missingTarget || !!preview.blockingErrors.length || (external && !path)" @click="apply()">
        {{ submitting ? '提交中…' : external ? '确认写回原目录' : '确认' + title }}
      </button>
    </div>
  </div>
</template>
