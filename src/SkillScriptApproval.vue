<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ApiError } from './api'
import { executionLabels } from './commands'
import { getSkillExecution, scriptError, scriptSucceeded, type SkillExecution } from './skillExecutions'
import { matchesScript, readScriptText, type ScriptApproval, type ScriptPackage } from './skillApprovals'
import { sizeLabel } from './skills'
import { store } from './store'
import type { Step } from './operations'

const props = defineProps<{ item: ScriptApproval, step?: Step, snapshot?: ScriptPackage, loadProblem: string }>()
const emit = defineEmits<{ execution: [agentId: string, executionId: string], retry: [] }>()
const script = computed(() => props.item.skillScript)
const executionId = computed(() => props.item.skillResult?.executionId || props.step?.executionId)
const execution = shallowRef<SkillExecution>()
const resultError = ref('')
const retryResult = ref(0)
let missingId: string | undefined
const selected = ref('')
const dependency = ref('')
const reading = ref(false)
const error = ref('')
let request = 0

watch([executionId, retryResult, () => props.item, () => store.operationRevision], async ([id, retry], [lastId, lastRetry], onCleanup) => {
  if (id !== lastId) execution.value = undefined
  // 记录已失效时，其他执行的通知不能反复触发同一失效链接。
  if (id && id === missingId && retry === lastRetry) return
  missingId = undefined
  resultError.value = ''
  if (!id) return
  let stale = false
  onCleanup(() => { stale = true })
  try {
    const result = await getSkillExecution(props.item.agentId, id)
    if (stale) return
    if (!matchesScript(props.item, result)) throw new Error('执行记录与本次审批不一致，请刷新核对。')
    execution.value = result
  } catch (cause) {
    if (stale) return
    if (cause instanceof ApiError && cause.status === 404) missingId = id
    execution.value = undefined
    resultError.value = (cause as Error).message
  }
}, { immediate: true })

async function viewFile(path: string) {
  const current = ++request
  selected.value = path
  error.value = dependency.value = ''
  reading.value = true
  try {
    const text = await readScriptText(props.item, path)
    if (current === request) dependency.value = text
  } catch (cause) {
    if (current === request) error.value = (cause as Error).message
  } finally {
    if (current === request) reading.value = false
  }
}
onBeforeUnmount(() => { request++ })
</script>

<template>
  <section class="ap-project">
    <div v-if="executionId" class="ap-step">
      <div>
        <strong v-if="execution?.status === 'SUCCEEDED' && !scriptSucceeded(execution)" class="ap-warning">结果待核对</strong>
        <strong v-else>{{ execution ? executionLabels[execution.status] : resultError ? '执行记录不可用' : '等待核对执行结果' }}</strong>
        <p v-if="execution?.exitCode != null">退出码 {{ execution.exitCode }}</p>
        <p v-if="execution?.errorCode" class="ap-warning">{{ scriptError(execution.errorCode) }}</p>
        <p v-if="execution?.summary">{{ execution.summary }}</p>
        <p v-if="step?.continued">{{ step.autoContinue ? '已自动继续' : '已手动继续' }}，本步骤不会重复执行。</p>
        <p v-else-if="step?.autoContinue">已选择成功后继续分析，尚未进入下一轮。</p>
      </div>
      <button v-if="execution" class="btn" @click="emit('execution', item.agentId, execution.id)">查看日志与输出文件</button>
      <p v-if="resultError" role="alert" class="ap-error">{{ resultError }} <button class="btn" @click="retryResult++">重试读取执行记录</button></p>
    </div>
    <dl class="ap-meta">
      <dt>冻结版本</dt><dd>{{ script.name }} v{{ script.skillVersion }} · <code>{{ script.relativePath }}</code></dd>
      <dt>申请原因</dt><dd>{{ script.reason }}</dd>
      <dt>解释器</dt><dd>{{ script.runtime }} · <code>{{ script.executable }}</code><br><code>SHA-256　{{ script.runtimeSha256 || '未提供' }}</code></dd>
      <dt>参数数组</dt><dd><code>{{ JSON.stringify(script.args) }}</code></dd>
      <dt>工作目录</dt><dd><code>{{ script.cwd }}</code></dd>
      <dt>输入副本</dt>
      <dd>
        <div v-for="(input, i) in script.inputs" :key="i">
          {{ input.displayName }} · {{ input.sourceType }} · {{ sizeLabel(input.sizeBytes) }}<br>
          <template v-if="input.path"><code>{{ input.path }}</code><br></template>
          <code>SHA-256　{{ input.sha256 }}</code>
        </div>
        <span v-if="!script.inputs.length">无</span>
      </dd>
      <dt>预计输出</dt>
      <dd><div v-for="path in script.outputs" :key="path"><code>{{ path }}</code></div><span v-if="!script.outputs.length">无声明文件</span></dd>
      <dt>权限</dt><dd>只读冻结包和已列输入，仅写本次输出目录。{{ script.network ? '申请访问网络' : '禁用网络' }}。</dd>
      <dt>超时限制</dt><dd>{{ script.timeoutSeconds }} 秒</dd>
      <dt>风险与影响</dt><dd>{{ script.impact }}</dd>
      <dt>继续时提供</dt><dd>{{ script.returnToModel }}</dd>
      <dt>执行包 SHA-256</dt><dd><code>{{ script.packageSha256 }}</code></dd>
    </dl>
    <h3>脚本正文</h3>
    <p v-if="loadProblem" class="ap-error" role="alert">{{ loadProblem }} <button class="btn" @click="emit('retry')">重新读取</button></p>
    <template v-else-if="snapshot">
      <pre class="ap-content" tabindex="0">{{ snapshot.text }}</pre>
      <details class="ap-package">
        <summary>执行包文件 · {{ snapshot.files.length }} 项</summary>
        <div v-for="file in snapshot.files" :key="file.path">
          <div class="ap-line">
            <strong>{{ file.path }}</strong><span>{{ sizeLabel(file.sizeBytes) }}</span>
            <button v-if="file.editable && file.path !== script.relativePath" class="btn" @click="viewFile(file.path)">查看正文</button>
          </div>
          <code>SHA-256　{{ file.sha256 }}</code>
          <template v-if="selected === file.path">
            <p v-if="reading" class="ap-note">正在读取冻结版本…</p>
            <p v-else-if="error" class="ap-error">{{ error }}</p>
            <pre v-else class="ap-content" tabindex="0">{{ dependency }}</pre>
          </template>
        </div>
      </details>
    </template>
    <p v-else class="ap-note">正在读取审批绑定的脚本…</p>
  </section>
</template>

<style scoped>
.ap-package { font-size:13px; margin-bottom:14px }
.ap-package summary { cursor:pointer; padding:8px 0 }
.ap-package > div { padding:10px 0; border-top:1px solid var(--line) }
.ap-package .ap-line { flex-wrap:wrap; margin-bottom:4px }
.ap-package button { margin-left:auto; height:30px }
.ap-package code { word-break:break-all; color:var(--sub) }
.ap-step div { min-width:0 }
</style>
