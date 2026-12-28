<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ApiError } from './api'
import { confirmScan, scanResult, scanSkills } from './skillApi'
import { describe, isScanResult, sizeLabel, skillProblem, type Candidate, type Scan, type ScanMode, type ScanResult, type SkillSpace } from './skills'
import { store, refreshSkillViews } from './store'
import SkillHistory from './SkillHistory.vue'

const props = defineProps<{ mode: ScanMode, space: SkillSpace, allowed: boolean }>()
const emit = defineEmits<{ busy: [state: boolean], done: [text: string] }>()
const root = ref('')
const linked = props.mode === 'LINK'
const label = linked ? '关联' : '导入'
const scan = shallowRef<Scan>()
const chosen = ref(new Map<string, boolean>())
const results = shallowRef<ScanResult>()
const error = ref('')
const busy = ref(false)
const uncertain = ref(false)
const reviewing = ref(false)
defineExpose({ uncertain })
const expired = ref(false)
const local = ref<{ id: string, path: string, text: string, error: string }>()
function issue(row: Candidate) {
  return [...new Set([skillProblem(row.reason),skillProblem(describe(row.conflict))].filter(Boolean))].join(' ') || '无法接入'
}
function environment(path: string) {
  const ext = path.split('.').pop()?.toLowerCase()
  const type = ext === 'py' ? 'PYTHON' : ext === 'ps1' ? 'POWERSHELL' : ext === 'sh' ? 'SHELL' : ''
  const runtime = store.skillCapabilities?.runtimes.find(r => r.type === type)
  return runtime ? runtime.type + ' · ' + (runtime.available ? '可用' : runtime.reason || '不可用') : '暂不支持此解释器'
}
// 扫描只给相对路径。浏览器选择的同名文件只供本地核对，不能作为审批或接入依据。
async function readScript(event: Event, id: string, path: string) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  local.value = { id,path,text:'',error:'' }
  const view = local.value
  if (file.name !== path.split('/').pop()) { view.error='文件名与脚本不符。'; return }
  if (file.size > (store.skillCapabilities?.limits.maxTextBytes ?? 0)) { view.error='超过可预览的文本上限。'; return }
  try { view.text = new TextDecoder('utf-8',{ fatal:true }).decode(await file.arrayBuffer()) }
  catch { view.error='无法读取为 UTF-8 文本。' }
}
const readonly = computed(() => !!results.value || busy.value || uncertain.value || expired.value)
const success = computed(() => results.value?.items.filter(row => row.status === 'APPLIED').length ?? 0)
let timer: number | undefined
onBeforeUnmount(() => clearTimeout(timer))
async function search(path = root.value.trim()) {
  if (busy.value || !path || !props.allowed || uncertain.value) return
  busy.value = true
  error.value = ''
  clearTimeout(timer)
  root.value = path
  scan.value = results.value = undefined
  local.value = undefined
  chosen.value.clear()
  expired.value = false
  try {
    const data = await scanSkills(props.space, path, props.mode)
    if (!data.scanId || data.mode !== props.mode || !Number.isFinite(data.expiresAt)) throw new Error('扫描响应与本次接入不一致。')
    scan.value = data
    timer = window.setTimeout(() => { expired.value = true }, data.expiresAt - Date.now())
  } catch (cause) { error.value = (cause as Error).message }
  finally { busy.value = false }
}
function outcome(id: string) { return results.value?.items.find(row => row.candidateId === id) }
// 人工核对只结束本批次，旧选项和原确认入口一并清空。下一批须重新扫描并勾选。
function finishReview() {
  if (!uncertain.value || busy.value) return
  clearTimeout(timer)
  scan.value = undefined
  chosen.value.clear()
  local.value = undefined
  error.value = ''
  expired.value = uncertain.value = false
  refreshSkillViews()
}
async function submit() {
  const data = scan.value
  if (!props.allowed || !data || busy.value || !chosen.value.size || results.value) return
  if (!uncertain.value && Date.now() >= data.expiresAt) { expired.value = true; return }
  busy.value = true
  emit('busy', true)
  error.value = ''
  try {
    const selections = Array.from(chosen.value, ([candidateId, enabled]) => ({ candidateId, enabled }))
    // 查询同一扫描批次解决回执丢失。不可重放确认，也不把旧成功项带入重扫。
    const result = uncertain.value ? await scanResult(props.space, data.scanId)
      : await confirmScan(props.space, data.scanId, selections).catch(cause => {
          if (cause.status && cause.status < 500 && cause.status !== 408) throw cause
          // 补查失败（包括重启后的 404）不能证明原确认失败。
          uncertain.value = true
          return scanResult(props.space, data.scanId)
        })
    if (!isScanResult(result, data, [...chosen.value.keys()])) {
      throw new Error('未查到本批次的完整结果。')
    }
    results.value = result
    uncertain.value = false
    refreshSkillViews()
  } catch (cause) {
    if (!uncertain.value && cause instanceof ApiError && cause.status > 0 && cause.status < 500) {
      expired.value = true
      error.value = cause.message
    } else {
      uncertain.value = true
      error.value = '接入结果待核对，请勿重复接入。' + (cause as Error).message
    }
  } finally { busy.value = false; emit('busy', false) }
}
</script>

<template>
  <div v-if="reviewing" class="sk-body">
    <div class="sk-inline">
      <button class="btn" @click="reviewing=false">返回原批次</button>
      <strong>{{ space.scope==='PUBLIC' ? '公共' : '专属' }}技能管理记录</strong>
    </div>
    <SkillHistory :space="space"/>
  </div>
  <div v-else class="sk-body">
    <div class="sk-scroll sk-sheet">
      <h2>{{ linked ? '关联本地原目录' : '导入独立副本' }} · {{ space.scope==='PUBLIC' ? '公共空间' : '专属空间' }}</h2>
      <p :class="linked ? 'sk-warn' : 'sk-muted'">{{ linked ? '后续同步会读取原目录，编辑或恢复会写回原文件。解除关联时保留原件。' :
        '导入后副本由平台管理，修改与删除都不会影响原件。' }} 扫描仅预览当前目录或直接子目录，不执行脚本。</p>
      <form class="sk-inline" @submit.prevent="search()">
        <input v-model="root" class="field sk-grow" aria-label="本机技能目录" placeholder="输入本机完整目录，例如 D:\Skills" autocomplete="off"
          :disabled="busy || uncertain" @input="scan=undefined; error=''"/>
        <button type="submit" class="btn" :disabled="busy || !root.trim() || !allowed || uncertain">{{ scan ? '重新扫描' : busy ? '扫描中…' : '扫描预览' }}</button>
      </form>
      <p v-if="error" class="sk-error" role="alert">{{ error }}</p>
      <template v-if="scan">
        <p v-if="results" class="sk-notice" role="status">{{ label }}成功 {{ success }} 项，失败 {{ results.items.length-success }} 项。</p>
        <div v-else-if="uncertain" class="sk-warn">
          <p>原批次 {{ scan.scanId }}。请查询原批次结果，或在管理记录中逐项核对后再扫描。</p>
          <div class="sk-inline">
            <button class="btn" :disabled="busy" @click="reviewing=true">查看管理记录</button>
            <button class="btn" :disabled="busy" @click="finishReview">已人工核对，结束本批次</button>
          </div>
        </div>
        <p v-else-if="expired" class="sk-warn">本次预览已过期，请重新扫描。</p>
        <p v-else class="sk-muted">{{ scan.items.length ? '发现 ' + scan.items.length + ' 个候选，勾选要接入的技能。' : '未发现技能，请确认目录中有 SKILL.md。' }}</p>
        <div v-for="row in scan.items" :key="row.candidateId" class="sk-entry">
          <div class="sk-inline">
            <label><input type="checkbox" :checked="chosen.has(row.candidateId)" :disabled="!row.selectable || readonly"
              @change="chosen.has(row.candidateId) ? chosen.delete(row.candidateId) : chosen.set(row.candidateId,false)">
              <strong>{{ row.name || row.inputPath }}</strong></label>
            <small>{{ row.fileCount }} 个文件 · {{ sizeLabel(row.sizeBytes) }}</small>
            <label v-if="chosen.has(row.candidateId)" class="sk-right"><input type="checkbox" :checked="chosen.get(row.candidateId)"
              :disabled="readonly" @change="chosen.set(row.candidateId,!chosen.get(row.candidateId))"> 接入后启用</label>
          </div>
          <p>{{ row.description }}</p>
          <p class="sk-muted">{{ row.inputPath }}{{ row.resolvedPath && row.resolvedPath !== row.inputPath ? ' → ' + row.resolvedPath : '' }}</p>
          <p v-if="row.aliases?.length">重复来源已合并　{{ row.aliases.join('、') }}</p>
          <p v-if="row.conflict || !row.selectable || row.reason" class="sk-warn">{{ issue(row) }}</p>
          <details v-if="row.scripts?.length">
            <summary>脚本与环境 · {{ row.scripts.length }} 项</summary>
            <div v-for="(script,index) in row.scripts" :key="index" class="sk-facts">
              <template v-if="typeof script==='string'">
                <strong>{{ script }}</strong>
                <span>{{ environment(script) }}</span>
                <label v-if="row.selectable">选取同名脚本核对正文（仅本机预览）
                  <input type="file" :aria-label="'核对 '+script" @change="readScript($event,row.candidateId,script)">
                </label>
                <template v-if="local?.id===row.candidateId && local.path===script">
                  <p v-if="local.error" class="sk-error">{{ local.error }}</p>
                  <template v-else>
                    <p class="sk-muted">扫描未提供文件摘要，无法核验此文件与候选是否一致。接入时仍以服务端扫描为准。</p>
                    <pre class="sk-script">{{ local.text }}</pre>
                  </template>
                </template>
              </template>
              <span v-else>{{ describe(script) }}</span>
            </div>
          </details>
          <div v-if="outcome(row.candidateId)" class="sk-inline">
            <span v-if="outcome(row.candidateId)?.status==='APPLIED'">{{ label }}成功</span>
            <template v-else>{{ label }}失败　{{ skillProblem(outcome(row.candidateId)?.errorCode) }}
              <button class="btn" @click="search(row.inputPath)">仅重扫此项</button>
            </template>
          </div>
        </div>
      </template>
    </div>
    <div v-if="scan" class="sk-foot">
      <button v-if="results" class="btn primary" @click="emit('done',label + '成功 ' + success + ' 项')">返回技能列表</button>
      <template v-else>
        <span v-if="!uncertain" class="sk-muted">预览有效至 {{ new Date(scan.expiresAt).toLocaleTimeString() }}</span>
        <button class="btn primary" :disabled="busy || !allowed || !chosen.size || (expired && !uncertain)" @click="submit">
          {{ uncertain ? '查询原批次结果' : '确认' + label + ' ' + chosen.size + ' 项' }}</button>
      </template>
    </div>
  </div>
</template>
