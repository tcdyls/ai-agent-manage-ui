<script setup lang="ts">
import { computed } from 'vue'
import { ExternalLink } from 'lucide-vue-next'
import { savedVersion, type ChangeApproval } from './skillApprovals'
import { describe, sources } from './skills'
import SkillDiff from './SkillDiff.vue'

const props = defineProps<{ item: ChangeApproval }>()
const emit = defineEmits<{ skill: [agentId: string, skillId: string, version: number] }>()
const change = computed(() => props.item.skillChange)
const saved = computed(() => savedVersion(props.item))
</script>

<template>
  <section class="ap-project">
    <div v-if="saved" class="ap-step">
      <strong>已保存 · {{ change.name }} v{{ saved.version }}</strong>
      <button class="btn" @click="emit('skill', item.agentId, saved.id, saved.version)">查看此版本<ExternalLink :size="14" /></button>
    </div>
    <dl class="ap-meta">
      <dt>目标空间</dt><dd>当前智能体专属 · {{ change.action === 'CREATE' ? '新建' : '编辑' }}「{{ change.name }}」</dd>
      <dt>保存后</dt><dd>{{ sources[change.source] || '来源未提供' }} · {{ change.enabled == null ? '未提供启用状态' : change.enabled ? '启用' : '停用' }}</dd>
      <template v-if="change.action === 'EDIT'">
        <dt>基准版本</dt><dd>v{{ change.baseVersion }} · 修订 {{ change.revision }} · {{ change.skillId }}</dd>
      </template>
      <dt>建议理由</dt><dd>{{ change.reason }}</dd>
      <dt>影响范围</dt><dd>{{ change.impact }}<div class="ap-effects">{{ describe(change.effects) }}</div></dd>
      <dt>写入位置</dt>
      <dd v-if="change.writeBack" class="ap-warning"><strong>将修改本机原文件</strong><br><code>{{ change.externalPath }}</code></dd>
      <dd v-else>平台托管目录</dd>
    </dl>
    <details v-if="change.sha256" class="ap-digests">
      <summary>核对目录摘要</summary>
      <dl class="ap-meta">
        <template v-if="change.rootKey"><dt>原目录标识</dt><dd><code>{{ change.rootKey }}</code></dd></template>
        <template v-if="change.baseSha256"><dt>原 SHA-256</dt><dd><code>{{ change.baseSha256 }}</code></dd></template>
        <dt>新 SHA-256</dt><dd><code>{{ change.sha256 }}</code></dd>
      </dl>
    </details>
    <p v-if="item.status === 'PENDING'" class="ap-note">启用后将优先使用专属版，同名公共版仍保留。如需调整，请先拒绝，再重新提议或进入编辑器修改。</p>
    <h3>文件差异 · {{ change.changes.length }} 项</h3>
    <SkillDiff :changes="change.changes" />
  </section>
</template>

<style scoped>
.ap-effects { white-space:pre-wrap }
.ap-digests summary { font-size:13px; cursor:pointer; margin:8px 0 }
</style>
