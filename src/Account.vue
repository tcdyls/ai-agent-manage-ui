<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CircleUserRound, ExternalLink, LogOut, RefreshCw, X } from 'lucide-vue-next'
import { api } from './api'
import { notify, refreshAuth, reload, showError, store } from './store'
import type { AuthStatus } from './types'

const emit = defineEmits<{ settings: [agentId?: string, conversationId?: string] }>()
const descriptions: Record<AuthStatus, [string, string]> = {
  NOT_LOGGED_IN: ['连接 ChatGPT', '连接后可验证模型并发送消息。未登录时可以管理本地助手和历史会话。'],
  PLAN_DENIED: ['套餐未授权', '请重新连接有可用套餐权限的账号。'],
  UNVERIFIED: ['验证模型', '已授权。验证模型将使用一次真实推理额度。'],
  READY: ['账号已就绪', '所有助手共享该账号的套餐额度。发送前会检查所选模型是否已验证。'],
  AUTH_EXPIRED: ['授权已过期', '请使用原账号重新完成授权。'],
  USAGE_LIMIT: ['额度不足', '请在额度恢复后重新验证模型。等待任务和草稿已保留。'],
}
const state = computed(() => store.auth?.status)
const info = computed(() => state.value ? descriptions[state.value] : ['检查账号', '请检查本机服务连接。'])
const dialog = ref<HTMLDialogElement>()
const busy = ref('')
const link = ref('')
const error = ref('')
const confirmLogout = ref(false)
let poll: ReturnType<typeof setInterval>
let expire: ReturnType<typeof setTimeout>

function endLogin() {
  clearInterval(poll)
  clearTimeout(expire)
  link.value = ''
}

function open() {
  error.value = ''
  confirmLogout.value = false
  dialog.value?.showModal()
}
function settings() {
  dialog.value?.close()
  emit('settings')
}
defineExpose({ open })

function focus() {
  if (!busy.value) refreshAuth().catch(showError)
}
onMounted(() => window.addEventListener('focus', focus))
onBeforeUnmount(() => {
  window.removeEventListener('focus', focus)
  endLogin()
})

watch(state, (status, old) => {
  if (status !== old && link.value) endLogin()
  if (status === 'READY') dialog.value?.close()
})

async function action(name: 'login' | 'verify' | 'logout' | 'status') {
  if (busy.value) return
  busy.value = name
  error.value = ''
  try {
    if (name === 'login') {
      const login = await api<{ authorizationUrl: string, expiresInSeconds: number }>('/api/auth/login', { method: 'POST' })
      const url = new URL(login.authorizationUrl)
      if (url.protocol !== 'https:') throw new Error('授权链接无效')
      link.value = url.href
      window.open(url.href, '_blank', 'noopener,noreferrer')
      poll = setInterval(focus, 3500)
      expire = setTimeout(() => {
        endLogin()
        error.value = '本次授权已超时，请重新连接'
      }, login.expiresInSeconds * 1000)
    } else if (name === 'verify') {
      await api('/api/auth/verify', { method: 'POST' })
      notify('模型验证完成')
    } else if (name === 'logout') {
      endLogin()
      const result = await api<{ revocation: string }>('/api/auth/logout', { method: 'POST' })
      confirmLogout.value = false
      const uncertain = result.revocation === 'UNCONFIRMED'
      notify(uncertain ? '已退出本机账号，远端撤销尚未确认' : '已退出账号', uncertain)
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '账号操作失败'
    if (!dialog.value?.open) showError(cause)
  } finally {
    busy.value = ''
    if (name !== 'login') await reload()
  }
}
</script>

<template>
  <button class="account-btn" :class="{ ready: state === 'READY' }" :aria-label="info[0]" :title="info[0]" @click="open">
    <CircleUserRound :size="17" /><span>{{ info[0] }}</span>
  </button>
  <dialog ref="dialog" class="account-box" aria-label="账号与授权" @close="endLogin">
    <header><strong>账号与授权</strong><button class="icon-btn" aria-label="关闭" @click="dialog?.close()"><X :size="18" /></button></header>
    <h3>ChatGPT</h3>
    <p>{{ store.p5 && state === 'READY' ? '至少一个模型已通过验证。发送前请核对所选模型的验证状态。' : info[1] }}</p>
    <div class="account-flags">
      <span :class="{ ok: store.auth?.loggedIn }">{{ store.auth?.loggedIn ? '已登录' : '未登录' }}</span>
      <span :class="{ ok: store.auth?.planAuthorized }">套餐{{ store.auth?.planAuthorized ? '已授权' : '未授权' }}</span>
      <span :class="{ ok: store.auth?.modelVerified }">模型{{ store.auth?.modelVerified ? '已验证' : '未验证' }}</span>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="confirmLogout">
      <p role="alert">退出会停止旧进程并取消所有排队任务，包括重启后暂停的任务。待审批的申请仍保留，不会自动执行。确认退出吗？</p>
      <footer>
        <button class="btn" @click="confirmLogout = false">取消</button>
        <button class="btn danger" :disabled="!!busy" @click="action('logout')">确认退出</button>
      </footer>
    </template>
    <template v-else-if="link">
      <p>请在授权页完成登录。若未打开新页面，可点击下方链接继续。请勿分享授权链接。</p>
      <footer>
        <button class="btn" @click="endLogin">取消等待</button>
        <a class="btn primary" :href="link" target="_blank" rel="noopener noreferrer">继续授权 <ExternalLink :size="15" /></a>
      </footer>
    </template>
    <footer v-else>
      <button class="btn" :disabled="!!busy" @click="action('status')"><RefreshCw :size="14" />刷新状态</button>
      <button v-if="store.auth?.loggedIn" class="btn" :disabled="!!busy" @click="confirmLogout = true"><LogOut :size="14" />退出</button>
      <button v-if="store.p5 && (state === 'UNVERIFIED' || state === 'USAGE_LIMIT' || state === 'READY')"
        class="btn primary" :disabled="!!busy" @click="settings">平台模型设置</button>
      <button v-else-if="store.p5 === false && (state === 'UNVERIFIED' || state === 'USAGE_LIMIT')" class="btn primary" :disabled="!!busy" @click="action('verify')">
        {{ busy === 'verify' ? '验证中…' : '验证模型' }}
      </button>
      <button v-else-if="state && ['NOT_LOGGED_IN', 'AUTH_EXPIRED', 'PLAN_DENIED'].includes(state)" class="btn primary" :disabled="!!busy" @click="action('login')">
        {{ busy === 'login' ? '连接中…' : '连接 ChatGPT' }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.account-btn { color:var(--deep); background:#fff3ed; min-height:32px; padding:4px 11px; font-size:13px; white-space:nowrap }
.account-btn.ready { background:#eef8f3; color:var(--green) }
@media (max-width:420px) {
  .account-btn span { display:none }
}
.account-box { width:min(420px,94vw); border:0; color:inherit; border-radius:20px; padding:22px 24px; box-shadow:0 20px 65px #1e251d21 }
.account-box::backdrop { background:#20221f55 }
header,footer,.account-flags { display:flex; align-items:center; gap:9px; flex-wrap:wrap }
header { margin-bottom:15px; justify-content:space-between; font-size:18px }
.account-flags { margin:14px 0; color:var(--muted); font-size:12px }
.account-flags span { padding:4px 8px; background:var(--tint); border-radius:7px }
.account-flags .ok { color:var(--green); background:#eef8f3 }
footer { margin-top:24px; justify-content:flex-end }
p { margin:8px 0; color:var(--sub); font-size:13px }
p[role=alert] { color:#b53726 }
</style>
