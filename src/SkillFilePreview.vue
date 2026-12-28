<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { FileBox } from 'lucide-vue-next'
import { byteCount, previewImage, renderMarkdown, type DraftFile } from './skillFiles'
import { sizeLabel } from './skills'

const props = defineProps<{ file: DraftFile, paths: string[] }>()
const emit = defineEmits<{ open: [path: string] }>()
const image = ref('')
const invalid = ref(false)
const rendered = computed(() => props.file.text !== undefined && /\.(?:md|markdown)$/i.test(props.file.path)
  ? renderMarkdown(props.file.path, props.file.text, props.paths) : null)

function release() {
  if (image.value) URL.revokeObjectURL(image.value)
  image.value = ''
}
watch(() => [props.file.blob, props.file.path], () => {
  release()
  invalid.value = false
  const { blob } = props.file
  if (blob && previewImage(props.file)) {
    // Blob URL 仅供 img 解码常见位图，不以内联文档打开上传内容。
    const ext = props.file.path.toLowerCase().split('.').at(-1)
    image.value = URL.createObjectURL(blob.slice(0, blob.size, 'image/' + (ext === 'jpg' ? 'jpeg' : ext)))
  }
}, { immediate: true })
onBeforeUnmount(release)

function openLink(event: Event) {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-skill-file]')?.dataset.skillFile
  if (target && props.paths.includes(target)) emit('open', target)
}
</script>

<template>
  <div class="sf-preview">
    <template v-if="rendered">
      <p v-if="rendered.missing.length" role="alert" class="sf-notice">找不到本地引用或路径越界：{{ rendered.missing.join('、') }}</p>
      <article class="sf-markdown" @click="openLink" @keydown.enter="openLink" v-html="rendered.html"></article>
    </template>
    <pre v-else-if="file.text !== undefined">{{ file.text }}</pre>
    <div v-else class="sf-attachment">
      <img v-if="image && !invalid" :src="image" :alt="file.path" @error="invalid = true"/>
      <FileBox v-else :size="40"/>
      <strong>{{ file.path }}</strong>
      <p>{{ file.blob?.type || file.original?.mediaType || '二进制文件' }} · {{ sizeLabel(byteCount(file)) }}</p>
      <p v-if="invalid || !image">此附件仅保留原始内容，无法安全预览。</p>
    </div>
  </div>
</template>
