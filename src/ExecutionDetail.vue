<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { RefreshCw, Terminal, X } from 'lucide-vue-next'
import { api } from './api'
import { executionLabels, executionPath, useExecution, type Execution } from './commands'
import { store } from './store'
import { taskTime } from './tasks'

const props = defineProps<{ agentId: string, executionId: string }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement>()
const { agentId, executionId } = props
const path = executionPath(executionId)
const { item, content, error, decision, confirm, sending, clipped, loading, canCancel, running, sync, cancel } =
  useExecution(agentId, path, async cancelling => {
    const current = cancelling
      ? await api<Execution>(path + '/cancel', { agentId, method: 'POST' })
      : await api<Execution>(path, { agentId })
    if (current.id !== executionId) throw new Error('执行标识不一致，请重新打开记录。')
    return current
  })

onMounted(() => dialog.value?.showModal())
watch(() => store.commandOutput, signal => { if (signal.id === props.executionId) void sync() })
</script>

<template>
  <dialog ref="dialog" class="command-dialog" aria-label="执行详情" @close="emit('close')">
    <header>
      <Terminal :size="18"/><h2>执行详情</h2>
      <button class="icon-btn" aria-label="刷新执行记录" :disabled="loading" @click="sync"><RefreshCw :size="15"/></button>
      <button class="icon-btn" aria-label="关闭执行详情" @click="dialog?.close()"><X :size="18"/></button>
    </header>
    <div class="cmd-body">
      <p v-if="error" class="cmd-alert" role="alert">{{ error }} <button class="btn" @click="sync">重试读取</button></p>
      <template v-if="item">
        <div class="cmd-row"><strong>{{ item.program }} · {{ item.operation }}</strong>
          <span class="cmd-status">{{ executionLabels[item.status] || item.status }}</span>
        </div>
        <p>所属项目　{{ store.projects.find(p => p.id === item?.projectId)?.name || item.projectId }}</p>
        <p>执行 ID　{{ item.id }}<br>审批 ID　{{ item.approvalId }}<br>任务 ID　{{ item.taskId }}</p>
        <p>提交 {{ taskTime(item.createdAt) }}　开始 {{ item.startedAt ? taskTime(item.startedAt) : '—' }}　结束 {{ item.finishedAt ? taskTime(item.finishedAt) : '—' }}</p>
        <p>退出码 {{ item.exitCode ?? '—' }}　{{ item.errorCode }}</p>
        <p v-if="item.status === 'TIMED_OUT' || item.status === 'PENDING_REVIEW'" class="cmd-alert">请核对执行记录和实际项目状态，不要重复执行。</p>
        <p v-if="decision" role="status">{{ decision }}</p>
        <div v-if="canCancel" class="cmd-row">
          <template v-if="confirm">
            <p>取消无法撤销已经生效的工作。</p>
            <button class="btn" @click="confirm = false">返回</button>
            <button class="btn danger" @click="cancel">确认取消命令</button>
          </template>
          <button v-else class="btn" :disabled="sending" @click="confirm = true">取消命令</button>
        </div>
        <h3>执行日志</h3>
        <p v-if="item.program === 'git' && item.operation === 'status'">后端会过滤部分路径，未跟踪的新目录可能不在输出中。请结合项目目录和逐文件结果核对。</p>
        <p v-if="clipped || item.truncated" class="cmd-alert">日志已截断，输出不完整。</p>
        <pre ref="log" class="cmd-log" tabindex="0">{{ content || (running ? '等待输出…' : '暂无输出') }}</pre>
      </template>
      <p v-else-if="loading">正在读取执行记录…</p>
    </div>
  </dialog>
</template>
