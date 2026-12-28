<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectApproval } from './approvals'
import { stepLabels, type FileChange, type Step } from './operations'
import type { Project } from './projects'
import { taskTime } from './tasks'

const props = defineProps<{ item: ProjectApproval, project?: Project, step?: Step, changes: FileChange[], p6: boolean }>()
const emit = defineEmits<{ execution: [id: string] }>()
const operation = computed(() => props.item.projectOperation)
const command = computed(() => operation.value.command)
const maven = computed(() => command.value?.command[0] === 'mvn')
const git = computed(() => command.value?.git)
const result = computed(() => props.item.executionResult)
const changeLabels: Record<string, string> = {
  PENDING: '待写入', WRITING: '写入中', APPLIED: '已生效', FAILED: '写入失败',
  SKIPPED: '已跳过', PENDING_REVIEW: '待核对',
}
const files = computed(() => {
  const { change, changes } = operation.value
  return (change ? [change] : changes ?? []).map((file, index) => ({
    file,
    // 文件记录按版本和从 1 开始的序号定位，名称仅用于交叉核对。
    record: props.changes.find(row => row.approvalId === props.item.id && row.position === index + 1 && row.path === file.path),
  }))
})
</script>

<template>
  <section class="ap-project">
    <div v-if="step" class="ap-step">
      <div>
        <strong>第 {{ step.stepNo }} 步 · {{ stepLabels[step.status] || step.status }}</strong>
        <p v-if="step.continued">{{ step.autoContinue ? '已自动继续' : '已手动继续' }}，本步骤不会重复执行。</p>
        <p v-else-if="step.autoContinue">本步已选择自动继续，尚未进入下一轮。</p>
      </div>
      <button v-if="step.executionId" class="btn" @click="emit('execution', step.executionId)">查看执行日志</button>
    </div>
    <dl class="ap-meta">
      <dt>所属项目</dt><dd>{{ project?.name || '项目已移除或不可用' }} · {{ operation.projectId }}</dd>
      <dt v-if="project">项目目录</dt><dd v-if="project"><code>{{ project.rootPath }}</code></dd>
      <dt>申请原因</dt><dd>{{ operation.reason }}</dd>
      <dt>影响范围</dt><dd>{{ operation.impact }}</dd>
      <dt>核验方式</dt><dd>{{ operation.verification }}</dd>
      <dt>申请大小</dt><dd>{{ item.sizeBytes }} 字节 · UTF-8</dd>
      <dt>申请 SHA-256</dt><dd><code>{{ item.sha256 }}</code></dd>
    </dl>
    <template v-if="item.deliveryType === 'PROJECT_FILE_BATCH'">
      <h3>批量文件变更 · {{ operation.fileCount }} 个文件</h3>
      <p v-if="item.status === 'PENDING'" class="ap-note">整批批准或拒绝。批准前不会创建目录，预检冲突不写入，途中中断可能已有部分文件生效。</p>
    </template>
    <article v-for="({ file: change, record }, index) in files" :key="index" class="ap-change">
      <h3>{{ change.before === null ? '新增文件' : '修改文件' }} · {{ change.path }}</h3>
      <p v-if="change.addedLines != null && change.removedLines != null" class="ap-stat">
        <span>新增 {{ change.addedLines }} 行</span><span>删除 {{ change.removedLines }} 行</span>
      </p>
      <p v-if="change.newDirectories?.length" class="ap-note">涉及新目录　<code>{{ change.newDirectories.join('、') }}</code></p>
      <div v-if="record" class="ap-change-status" :data-status="record.status">
        <strong>{{ changeLabels[record.status] || record.status }}</strong>
        <span v-if="record.errorCode"> · {{ record.errorCode }}</span> · {{ taskTime(record.updatedAt) }}
        <p>原文件 SHA-256　<code>{{ record.beforeSha256 ?? '新增文件' }}</code></p>
        <p>目标 SHA-256　<code>{{ record.afterSha256 }}</code></p>
      </div>
      <p v-else-if="p6 && item.deliveryType === 'PROJECT_FILE_BATCH' && item.status === 'APPROVED'" class="ap-warning">
        暂未取得该文件的结果，请刷新审批并核对本机文件。
      </p>
      <p v-if="change.sha256 && !record" class="ap-note">原文件 SHA-256　<code>{{ change.sha256 }}</code></p>
      <h4>行差异</h4>
      <!-- 大批量差异直接展示全文，避免为每个短行建立大量 DOM 节点。 -->
      <pre v-if="change.diff.length > 32000" class="ap-content">{{ change.diff }}</pre>
      <pre v-else class="ap-content ap-diff"><span v-for="(line, i) in change.diff.split('\n')" :key="i"
        :class="{ added: line.startsWith('+'), removed: line.startsWith('-') }">{{ line }}</span></pre>
      <h4>原文件正文</h4>
      <p v-if="change.before === null" class="ap-note">目标文件尚不存在。</p>
      <p v-else-if="change.before === ''" class="ap-note">原文件为空。</p>
      <pre v-else class="ap-content">{{ change.before }}</pre>
      <h4>目标文件完整正文</h4>
      <pre v-if="change.after" class="ap-content">{{ change.after }}</pre>
      <p v-else class="ap-note">目标内容为空。</p>
    </article>
    <template v-if="command">
      <h3>命令范围</h3>
      <p v-if="maven" class="ap-warning">Maven 在隔离副本中离线运行。构建会执行项目代码和依赖，请仅批准可信项目。</p>
      <dl class="ap-meta">
        <dt>申请时项目目录</dt><dd><code>{{ command.projectRoot }}</code></dd>
        <dt>{{ maven ? '副本目录模板' : '实际工作目录' }}</dt><dd><code>{{ command.cwd }}</code></dd>
        <dt>执行程序</dt><dd><code>{{ command.executable }}</code></dd>
        <dt>命令与参数</dt><dd><code>{{ JSON.stringify(command.command) }}</code></dd>
        <dt>{{ maven ? '工具与依赖' : '程序' }} SHA-256</dt><dd><code>{{ command.sha256 }}</code></dd>
        <template v-if="command.indexSha256"><dt>{{ maven ? '项目输入' : '索引' }} SHA-256</dt><dd><code>{{ command.indexSha256 }}</code></dd></template>
      </dl>
      <section v-if="git" class="ap-git">
        <h3>Git 审批快照</h3>
        <dl class="ap-meta">
          <dt>分支</dt><dd>{{ git.branch }}</dd>
          <dt>HEAD</dt><dd><code>{{ git.head || '尚无提交' }}</code></dd>
          <dt>智能体 ID</dt><dd>{{ git.agentId }}</dd>
          <template v-if="git.author"><dt>提交作者</dt><dd>{{ git.author }}</dd></template>
          <template v-if="command.command[1] === 'commit'"><dt>提交说明</dt><dd>{{ command.command[3] }}</dd></template>
          <dt>涉及文件</dt>
          <dd>
            <div v-for="path in git.files" :key="path"><code>{{ path }}</code></div>
            <span v-if="!git.files?.length">无指定文件</span>
          </dd>
          <dt>文件 SHA-256</dt>
          <dd>
            <div v-for="(hash, path) in git.fileHashes" :key="path"><code>{{ path }} · {{ hash }}</code></div>
            <span v-if="!Object.keys(git.fileHashes ?? {}).length">此快照未提供</span>
          </dd>
        </dl>
        <template v-if="git.stagedDiff != null">
          <h4>待提交的暂存区差异</h4>
          <pre class="ap-content">{{ git.stagedDiff }}</pre>
        </template>
      </section>
      <template v-if="result">
        <h3>命令执行结果</h3>
        <p>退出码 {{ result.exitCode }} · 耗时 {{ result.durationMs }} 毫秒 · {{ result.timedOut ? '已超时' : '未超时' }}</p>
        <p v-if="result.truncated" class="ap-warning">输出已截断，仅显示部分内容。</p>
        <pre class="ap-content ap-command-output">{{ result.output || '无输出' }}</pre>
        <p v-if="result.artifactDirectory" class="ap-warning">
          构建结果目录（相对平台数据目录）　<code>{{ result.artifactDirectory }}</code><br>
          可能包含项目副本、测试数据和未脱敏报告，请谨慎保管。
        </p>
      </template>
      <p v-else-if="item.status === 'PENDING'" class="ap-note">
        {{ p6 ? '批准后异步排队，仅执行本次命令。请通过执行记录核对最终结果。' : '仅执行一次，时限 10 秒，最多返回 16 KiB 输出。' }}
      </p>
    </template>
  </section>
</template>
