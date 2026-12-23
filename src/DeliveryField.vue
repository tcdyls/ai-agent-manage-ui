<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, FileText } from 'lucide-vue-next'
import { changeDelivery, deliveryLabels, fileError } from './delivery'
import type { Delivery, DeliveryType } from './types'

const value = defineModel<Delivery>({ required: true })
defineProps<{ disabled?: boolean }>()
const type = computed({
  get: () => value.value.deliveryType,
  set: (type: DeliveryType) => { value.value = changeDelivery(value.value, type) },
})
const name = computed({
  get: () => value.value.fileName,
  set: (fileName: string) => { value.value = { ...value.value, fileName } },
})
const warning = computed(() => fileError(type.value, name.value))
</script>

<template>
  <div class="delivery" :class="{ file: type !== 'TEXT' }">
    <label class="delivery-type">
      <FileText :size="15"/>{{ deliveryLabels[type] }}<ChevronDown :size="13"/>
      <select v-model="type" aria-label="交付方式" :disabled="disabled">
        <option v-for="(label, key) in deliveryLabels" :key="key" :value="key">{{ label }}</option>
      </select>
    </label>
    <template v-if="type !== 'TEXT'">
      <input v-model="name" aria-label="文件名" class="field" maxlength="120" :disabled="disabled"
        :placeholder="type === 'TEXT_FILE' ? '例如，摘要.txt' : '例如，摘要.md'" :aria-invalid="!!warning" />
      <small :class="{ invalid: name && warning }">{{ warning || '预览并批准后保存' }}</small>
    </template>
  </div>
</template>

<style scoped>
.delivery { display:flex; flex-wrap:wrap; align-items:center; gap:6px; min-width:0; font-size:13px }
.delivery-type { display:inline-flex; align-items:center; gap:5px; color:var(--sub); border-radius:8px; padding:5px 7px; position:relative; cursor:pointer; font-size:12px }
.delivery-type:hover,.delivery-type:focus-within,.file .delivery-type { background:var(--peach); color:var(--deep) }
.delivery-type:focus-within { outline:2px solid #e65a3455 }
.delivery-type select { position:absolute; inset:0; width:100%; height:100%; opacity:0; cursor:pointer }
.delivery .field { padding:5px 9px; min-width:105px; width:155px; flex:1 }
.delivery small { color:var(--muted); font-size:12px; overflow-wrap:anywhere }
.delivery .invalid { color:#b23919 }
</style>
