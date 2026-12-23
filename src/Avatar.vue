<script setup lang="ts">
import { computed } from 'vue'
import type { Agent } from './types'
const props = withDefaults(defineProps<{ agent: Agent, size?: number }>(), { size: 36 })
const writer = computed(() => props.agent.id === 'writer')
const designer = computed(() => props.agent.id === 'designer')
const color = computed(() => designer.value ? '#ff896b' : writer.value ? '#9992f6' : '#68d4b1')
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 64 64" fill="none" stroke="#283247" stroke-width="2.4"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none">
    <path v-if="writer" d="M29 17Q22 6 30 7q4 0 5 7 3-8 8-6 5 4-7 10" :fill="color" />
    <g v-else-if="!designer"><path d="M32 17V9 M19 18l-4-5m30 5 4-5"/><circle cx="32" cy="7" r="4" :fill="color"/></g>
    <rect x="4" y="29" width="56" height="15" rx="6" :fill="color"/>
    <path d="M9 32Q9 16 25 16h14q16 0 16 16v9q0 14-15 14H24Q9 55 9 41Z" :fill="color"/>
    <rect x="13" y="23" width="38" height="27" rx="11" fill="#FFFCF4" stroke-width="1.9"/>
    <g v-if="designer" transform="rotate(-10 32 17)">
      <path d="M29 10q-1-5 5-6l2 3-3 4M10 21C7 14 17 8 29 8c13 0 24 7 25 13l-8 4H15Z" :fill="color"/>
      <path d="M15 21q15-3 32 1l-1 4H16Z" fill="#E8644D"/>
      <path d="M18 15q4-3 10-3" stroke="#FFD3BA"/>
    </g>
    <g v-if="writer" fill="#F8F6FF">
      <circle cx="23" cy="35" r="8"/><circle cx="41" cy="35" r="8"/><path d="M31 35q1-2 2 0M12 33l3 1m34 0 3-1"/>
    </g>
    <g v-else stroke="none" :fill="designer ? '#FFB5A2' : '#A5E7D0'">
      <ellipse cx="18" cy="41" rx="3.6" ry="2"/><ellipse cx="46" cy="41" rx="3.6" ry="2"/>
    </g>
    <path d="M23 34v3m18-3v3" stroke-width="4.5"/>
    <path :d="designer ? 'M28 41q4 5 8 0' : writer ? 'M29 44q3 2 6 0' : 'M29 42h6'" stroke-width="2"/>
  </svg>
</template>
