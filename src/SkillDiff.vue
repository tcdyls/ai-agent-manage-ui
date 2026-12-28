<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { diffLines } from 'diff'
import { ChevronDown } from 'lucide-vue-next'
import { sizeLabel, type SkillChange } from './skills'
import './skill-editor.css'

const props = defineProps<{ changes: SkillChange[] }>()
const labels = { ADD: '新增', UPDATE: '修改', DELETE: '删除' }
const selected = ref(0)
const full = ref(false)
const current = computed(() => props.changes[selected.value])
watch(() => props.changes, () => { selected.value = 0; full.value = false })
watch(selected, () => { full.value = false })

// 一次只计算展开文件的差异。大文件超过计算预算时仍完整展示前后文。
const chunks = computed(() => {
  const file = current.value
  if (!file || file.binary || full.value) return
  return diffLines(file.before ?? '', file.after ?? '', { timeout: 120 })
})
</script>

<template>
  <section class="sf-diff" aria-label="文件差异">
    <p v-if="!changes.length">没有文件变化</p>
    <div v-for="(file, index) in changes" :key="file.path">
      <button type="button" class="sf-change" :aria-expanded="index === selected" @click="selected = index === selected ? -1 : index">
        <ChevronDown :size="15"/><span :data-change="file.changeType">{{ labels[file.changeType] }}</span>
        <strong>{{ file.path }}</strong><small>{{ file.binary ? '二进制' : '文本' }}</small>
      </button>
      <template v-if="index === selected">
        <div v-if="file.binary" class="sf-pair">
          <div v-for="side in [{ title: '修改前', bytes: file.beforeBytes, hash: file.beforeSha256 },
            { title: '修改后', bytes: file.afterBytes, hash: file.afterSha256 }]" :key="side.title">
            <b>{{ side.title }}</b>
            <p v-if="side.bytes == null">无文件</p>
            <template v-else>
              <p>{{ file.path.split('.').at(-1)?.toUpperCase() }} · {{ sizeLabel(side.bytes) }}</p>
              <code>SHA-256　{{ side.hash }}</code>
            </template>
          </div>
        </div>
        <template v-else>
          <div class="sf-switch">
            <button type="button" :aria-pressed="!full" @click="full = false">逐行对比</button>
            <button type="button" :aria-pressed="full" @click="full = true">前后全文</button>
          </div>
          <pre v-if="chunks" class="sf-lines"><span v-for="(chunk, i) in chunks" :key="i" :class="{ 'sf-add': chunk.added, 'sf-remove': chunk.removed }"><i>{{ chunk.added ? '+' : chunk.removed ? '−' : ' ' }}</i>{{ chunk.value }}</span></pre>
          <template v-else>
            <small v-if="!full">差异较大，已完整列出两侧内容。</small>
            <div class="sf-pair">
              <div><b>修改前</b><pre>{{ file.before ?? '无文件' }}</pre></div>
              <div><b>修改后</b><pre>{{ file.after ?? '无文件' }}</pre></div>
            </div>
          </template>
        </template>
      </template>
    </div>
  </section>
</template>
