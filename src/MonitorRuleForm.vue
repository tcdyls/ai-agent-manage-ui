<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { api } from './api'
import { store } from './store'
import type { Agent } from './types'
import { checkRule, localStop, type MonitorRule, type RuleDefinition } from './monitor'
import { saveRule } from './monitorApi'

const props = defineProps<{ rule?: MonitorRule, agentId: string, busy: boolean, changed: boolean }>()
const emit = defineEmits<{ cancel: [], busy: [value: boolean], saved: [rule: MonitorRule] }>()
const rule = props.rule
const agentId = ref(props.agentId)
const choices = ref<Agent[]>([])
const available = computed(() => choices.value.filter(agent => store.agents.some(a => a.id === agent.id && a.enabled)))
const loading = ref(false)
const error = ref('')
const enabled = ref(true)
const stop = ref(localStop(rule?.stopAt ?? null))
// 编辑时只拷贝定义字段。角色、版本及最近一次采样不能随 PUT 提交。
const form = reactive({
  name: rule?.name ?? '', source: 'HTTP' as const, target: rule?.target ?? '', metric: rule?.metric ?? '',
  unit: rule?.unit ?? '', direction: rule?.direction ?? 'BELOW',
  warningThreshold: rule?.warningThreshold ?? '', criticalThreshold: rule?.criticalThreshold ?? '',
  recoveryThreshold: rule?.recoveryThreshold ?? '', ttlSeconds: rule?.ttlSeconds ?? 15,
  autoAnalyze: rule?.autoAnalyze ?? false, desktopEnabled: rule?.desktopEnabled ?? false, goal: rule?.goal ?? '',
})
const thresholds = { criticalThreshold: '严重阈值', warningThreshold: '预警阈值', recoveryThreshold: '恢复阈值' }

async function loadAgents() {
  if (rule) return
  loading.value = true
  error.value = ''
  try {
    choices.value = await api<Agent[]>('/api/agents?enabled=true')
    if (!available.value.some(a => a.id === agentId.value)) agentId.value = available.value[0]?.id ?? ''
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    loading.value = false
  }
}
onMounted(loadAgents)

async function submit() {
  if (props.busy || props.changed) return
  error.value = ''
  try {
    if (!rule && !available.value.some(a => a.id === agentId.value)) throw new Error('请先选择已启用的智能体。')
    const definition: RuleDefinition = {
      ...form, warningThreshold: +form.warningThreshold, criticalThreshold: +form.criticalThreshold,
      recoveryThreshold: +form.recoveryThreshold, stopAt: stop.value ? Date.parse(stop.value) : null,
    }
    checkRule(definition, Date.now())
    emit('busy', true)
    emit('saved', await saveRule(agentId.value, definition, rule?.id, enabled.value))
  } catch (cause) {
    error.value = (cause as Error).message
  } finally {
    emit('busy', false)
  }
}
</script>

<template>
  <form class="monitor-rule-form" @submit.prevent="submit">
    <div class="mc-scroll mc-fields">
      <p class="mc-hint mc-full">{{ rule ? '保存后规则版本递增，清空原读数、风险周期和当前建议。到期规则需另行启用。' : '由本机采集程序通过 HTTP 持续上报。创建规则不会自动读取屏幕或采集数据。' }}</p>
      <template v-if="!rule">
        <label class="mc-full">所属智能体
          <select v-model="agentId" name="agentId" class="field" required>
            <option v-if="!available.length" disabled value="">{{ loading ? '正在加载…' : '请先启用智能体' }}</option>
            <option v-for="a in available" :key="a.id" :value="a.id">{{ a.name }} · {{ a.id.slice(0, 6) }}</option>
          </select>
        </label>
        <button v-if="!loading && !available.length" type="button" class="btn" @click="loadAgents">刷新智能体</button>
      </template>
      <label>规则名称<input v-model.trim="form.name" name="name" class="field" maxlength="64" placeholder="例如，营地补给" required /></label>
      <label>监控对象<input v-model.trim="form.target" name="target" class="field" maxlength="128" placeholder="例如，北侧营地" required /></label>
      <label>指标名称<input v-model.trim="form.metric" name="metric" class="field" maxlength="64" placeholder="例如，粮食" required /></label>
      <label>单位<input v-model.trim="form.unit" name="unit" class="field" maxlength="32" placeholder="选填" /></label>
      <label>采集来源<select name="source" class="field" disabled><option>HTTP</option></select></label>
      <label>预警方向
        <select v-model="form.direction" name="direction" class="field">
          <option value="BELOW">低值预警</option><option value="ABOVE">高值预警</option>
        </select>
      </label>
      <div class="mc-thresholds mc-full">
        <label v-for="(title, key) in thresholds" :key="key">{{ title }}
          <input v-model.number="form[key]" :name="key" class="field" type="number" step="any" required />
        </label>
      </div>
      <small class="mc-full">{{ form.direction === 'BELOW' ? '严重阈值 < 预警阈值 < 恢复阈值' : '严重阈值 > 预警阈值 > 恢复阈值' }}</small>
      <label>读数有效期（秒）<input v-model.number="form.ttlSeconds" name="ttlSeconds" class="field" type="number" min="1" max="86400" required /></label>
      <label>停止时间（选填）<input v-model="stop" name="stopAt" class="field" type="datetime-local" step="0.001" /></label>
      <label class="mc-full">分析目标
        <textarea v-model="form.goal" name="goal" class="field" rows="2" maxlength="2000" placeholder="选填，例如预估返程前是否需要补给" />
      </label>
      <label class="mc-check mc-full"><input v-model="form.autoAnalyze" name="autoAnalyze" type="checkbox" />自动分析首次异常和风险升级</label>
      <small class="mc-full">开启后可能消耗套餐额度。关闭时仍会记录本地事件。</small>
      <label class="mc-check mc-full"><input v-model="form.desktopEnabled" name="desktopEnabled" type="checkbox" />Windows 提醒（需要同时开启账号总开关）</label>
      <label v-if="!rule" class="mc-check mc-full"><input v-model="enabled" name="enabled" type="checkbox" />创建后启用</label>
    </div>
    <p v-if="changed" class="mc-error" role="alert">规则已在其他页面更新。请先复制需要保留的内容，再返回并重新编辑。</p>
    <p v-else-if="error" class="mc-error" role="alert">{{ error }}</p>
    <footer>
      <button class="btn" type="button" :disabled="busy" @click="emit('cancel')">取消</button>
      <button class="btn primary" type="submit" :disabled="busy || changed || loading || !agentId">{{ rule ? '保存修改' : '创建规则' }}</button>
    </footer>
  </form>
</template>
