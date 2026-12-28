<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Download, RefreshCw, Terminal, X } from 'lucide-vue-next'
import { ApiError } from './api'
import { executionLabels, useExecution } from './commands'
import { downloadOutput, getSkillExecution, scriptError, scriptSucceeded, skillExecutionPath } from './skillExecutions'
import { store } from './store'
import { duration, taskTime } from './tasks'
import './commands.css'

const props = defineProps<{ agentId: string, executionId: string }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const downloading = ref('')
const fileError = ref('')
const now = ref(Date.now())
const { agentId, executionId } = props
const { item, content, error, missing, decision, confirm, sending, clipped, loading, canCancel, running, sync, cancel } =
  useExecution(agentId, skillExecutionPath(executionId), cancelling => getSkillExecution(agentId, executionId, cancelling),
    cause => cause instanceof ApiError && cause.status === 404)

const elapsed = computed(() => {
  const start = item.value?.startedAt
  const finish = item.value?.finishedAt ?? (running.value ? now.value : null)
  return start != null && finish != null ? duration(Math.max(0, finish - start)) : '—'
})
let timer: ReturnType<typeof setInterval>
watch(running, active => {
  clearInterval(timer)
  if (active) {
    now.value = Date.now()
    timer = setInterval(() => { now.value = Date.now() }, 1000)
  }
})
watch(() => store.skillLog, signal => { if (!missing.value && signal.agentId === agentId && signal.id === executionId) void sync() })
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => clearInterval(timer))

async function download(id: string) {
  if (!item.value || downloading.value) return
  downloading.value = id
  fileError.value = ''
  try {
    await downloadOutput(item.value, id)
  } catch (cause) {
    fileError.value = (cause as Error).message
    void sync()
  } finally {
    downloading.value = ''
  }
}
</script>

<template>
  <dialog ref="dialog" class="command-dialog" aria-label="技能脚本执行详情" @close="emit('close')">
    <header>
      <Terminal :size="18" /><h2>技能脚本执行详情</h2>
      <button class="icon-btn" aria-label="刷新脚本执行记录" :disabled="loading" @click="sync"><RefreshCw :size="15" /></button>
      <button class="icon-btn" aria-label="关闭执行详情" @click="dialog?.close()"><X :size="18" /></button>
    </header>
    <div class="cmd-body">
      <p v-if="error" class="cmd-alert" role="alert">{{ error }} <button class="btn" @click="sync">重试读取</button></p>
      <template v-if="item">
        <div class="cmd-row">
          <strong>{{ store.agents.find(a => a.id === item?.agentId)?.name || agentId }} · 技能 v{{ item.skillVersion }}</strong>
          <span v-if="item.status === 'SUCCEEDED' && !scriptSucceeded(item)" class="cmd-status" role="status">结果待核对</span>
          <span v-else class="cmd-status" :data-status="item.status" role="status">{{ executionLabels[item.status] || item.status }}</span>
        </div>
        <p>耗时 {{ elapsed }}　退出码 {{ item.exitCode ?? '—' }}　开始 {{ item.startedAt ? taskTime(item.startedAt) : '—' }}</p>
        <details>
          <summary>查看关联标识和时间</summary>
          <p>技能 ID　{{ item.skillId }}<br>执行 ID　{{ item.id }}<br>审批 ID　{{ item.approvalId }}<br>任务 ID　{{ item.taskId }}</p>
          <p>结束 {{ item.finishedAt ? taskTime(item.finishedAt) : '—' }}</p>
        </details>
        <p v-if="item.summary">{{ item.summary }}</p>
        <p v-if="item.errorCode" class="cmd-alert">{{ scriptError(item.errorCode) }}</p>
        <p v-if="item.status === 'PENDING_REVIEW'" class="cmd-alert">请在任务详情中核对执行结果。系统不会重复运行，也不会自动继续分析。</p>
        <p v-else-if="item.status === 'TIMED_OUT'">脚本已超过本次批准的时间限制。再次运行需要重新申请。</p>
        <p v-else-if="item.status === 'CANCELLING'">正在等待取消结果，请以最终状态为准。</p>
        <p v-if="decision" role="status">{{ decision }}</p>
        <div v-if="canCancel" class="cmd-row">
          <template v-if="confirm">
            <p>仅取消这一次脚本执行，已发生的操作不会撤销。</p>
            <button class="btn" @click="confirm = false">返回</button>
            <button class="btn danger" @click="cancel">确认取消执行</button>
          </template>
          <button v-else class="btn" :disabled="sending" @click="confirm = true">取消执行</button>
        </div>
        <section v-if="item.outputs?.length">
          <h3>输出文件</h3>
          <p v-if="!scriptSucceeded(item)" class="cmd-alert">仅在脚本成功、全部声明的产出通过核验后开放下载。</p>
          <article v-for="output in item.outputs" :key="output.id">
            <div class="cmd-row">
              <strong>{{ output.name }}</strong>
              <button v-if="scriptSucceeded(item)" class="btn" :disabled="!!downloading" @click="download(output.id)">
                <Download :size="14" />{{ downloading === output.id ? '下载中…' : '下载' }}
              </button>
            </div>
            <details>
              <summary>{{ output.sizeBytes }} 字节 · {{ output.verified ? '已核验' : '未核验' }}</summary>
              <code>SHA-256　{{ output.sha256 }}</code>
            </details>
          </article>
          <p v-if="fileError" role="alert" class="cmd-alert">{{ fileError }}</p>
        </section>
      </template>
      <p v-else-if="loading">正在读取执行记录…</p>
      <p v-if="missing">已暂停自动刷新。请核对所属智能体和执行记录后手动刷新。</p>
      <template v-if="item || content">
        <h3>{{ missing ? '此前已读取的日志' : '执行日志' }}</h3>
        <p v-if="clipped" class="cmd-alert">日志已截断，输出不完整。</p>
        <pre ref="log" class="cmd-log" tabindex="0">{{ content || (running ? '等待输出…' : '暂无输出') }}</pre>
      </template>
    </div>
  </dialog>
</template>

<style scoped>
summary { cursor:pointer; color:var(--sub) }
article + article { margin-top:12px; border-top:1px solid var(--line) }
.cmd-row strong { min-width:0 }
.cmd-row strong + button { margin-left:auto }
.cmd-status[data-status="SUCCEEDED"] { background:#e5f6ed; color:#156249 }
.cmd-status[data-status="FAILED"], .cmd-status[data-status="TIMED_OUT"] { background:#ffe9e5; color:#942f20 }
</style>
