<template>
  <v-dialog :model-value="true" max-width="1100" scrollable
    :aria-label="t('managed.title')" @update:model-value="emit('close')">
    <v-card class="managed-panel" :dir="['ar', 'fa', 'ps'].includes(locale) ? 'rtl' : 'ltr'">
      <header class="d-flex align-center flex-wrap ga-2 pa-3">
        <strong>{{ t('managed.title') }}</strong>
        <v-spacer />
        <v-btn variant="tonal" :disabled="busy || !!preview" @click="refresh">
          {{ t('common.refresh') }}
        </v-btn>
        <v-btn icon="mdi-close" variant="text" :aria-label="t('common.close')" @click="emit('close')" />
      </header>
      <div class="px-3 pb-2 text-body-small">
        {{ t('managed.notice') }}
        <template v-if="data">
          · {{ date(data.asOf) }} · <b>{{ data.items.length }} / {{ total }}</b>
        </template>
      </div>
      <v-progress-linear v-if="busy" indeterminate />
      <v-alert v-if="error" type="error" density="compact" role="alert">{{ error }}</v-alert>
      <v-alert v-if="receipt" type="success" density="compact" role="status">
        {{ t('managed.ack') }} ✓ · {{ receipt.count }} · {{ date(receipt.at) }}
      </v-alert>
      <v-alert v-if="data?.audioUnavailable || blocked" type="warning" density="compact">
        {{ t('managed.audioUnavailable') }}
      </v-alert>
      <div v-if="armed" class="d-flex flex-wrap align-center ga-2 px-3 mb-2" role="status">
        <b>{{ armed.group1 }} · {{ armed.position }}</b>
        <span>{{ t('managed.tone') }} {{ liveTone ?? '—' }}</span>
        <v-btn size="small" @click="disarm">{{ t('managed.stopMonitor') }}</v-btn>
      </div>
      <v-card-text v-if="data" class="pa-3">
        <v-alert v-if="data.limited" type="warning" density="compact" class="mb-2">
          {{ t('managed.limited') }}
        </v-alert>
        <template v-if="!preview">
          <div v-for="desk in data.audio" :key="desk.route" class="d-flex flex-wrap align-center ga-2 mb-2">
            <v-icon :icon="desk.point.value ? 'mdi-volume-high' : 'mdi-volume-off'" />
            <b>{{ desk.group1 }} · {{ desk.position }}</b>
            <span>{{ t('managed.' + desk.output) }} · {{ t('managed.tone') }} {{ desk.point.beepType }}</span>
            <v-spacer />
            <v-btn v-if="desk.output === 'browser' && !armed" size="small" variant="tonal"
              :disabled="busy" @click="arm(desk)">
              {{ t('managed.monitor') }} {{ preferred === binding(desk) ? '★' : '' }}
            </v-btn>
            <v-btn v-if="desk.output === 'browser' && desk.point.value && !armed" size="small"
              :disabled="busy" variant="tonal" @click="play(desk)">{{ t('managed.play') }}</v-btn>
            <v-btn v-if="canAck && desk.point.value" size="small" variant="outlined"
              :disabled="busy" @click="silence(desk)">{{ t('tabularViewer.silenceBeep') }}</v-btn>
          </div>
        </template>
        <ManagedControls v-if="data.controls?.length && !preview" :key="data.asOf"
          :controls="data.controls" :as-of="data.asOf" :busy="busy" @control="control" />
        <table v-if="total" class="counts">
          <thead>
            <tr>
              <th>{{ t('managed.position') }}</th>
              <th>{{ t('register.priority') }}</th>
              <th v-for="key in states" :key="key">{{ t('managed.' + key) }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="g in data.summary" :key="JSON.stringify([g.position, g.priority])">
              <th>{{ g.position }}</th><td>P{{ g.priority }}</td>
              <td v-for="key in states" :key="key">{{ g[key] }}</td>
            </tr>
          </tbody>
        </table>
        <p v-else role="status">{{ t('tabularViewer.noData') }}</p>
        <article v-for="row in visible" :key="row.id" class="occurrence">
          <div class="d-flex align-center flex-wrap ga-2">
            <input v-if="canAck && !row.acknowledged && !preview" v-model="selected"
              type="checkbox" :value="row.id" :disabled="busy"
              :aria-label="row.tag + ' ' + row.id" />
            <bdi class="priority">P{{ row.priority }}</bdi>
            <strong>{{ row.tag }}</strong>
            <span>{{ row.group1 }} · {{ row.position }}</span>
            <v-spacer />
            <b>{{ t('managed.' + (row.acknowledged ? 'acknowledged' : row.active ? 'active' : 'returned')) }}</b>
          </div>
          <div class="text-body-small">{{ date(row.raisedAt) }} · <bdi>{{ row.id }}</bdi></div>
          <p><strong>{{ t('register.response') }}</strong> · {{ row.response || '—' }}</p>
        </article>
      </v-card-text>
      <v-card-actions v-if="canAck && data" class="flex-wrap">
        <template v-if="preview">
          <span>{{ t('managed.expires') }} · {{ date(preview.expiresAt) }}</span>
          <v-spacer />
          <v-btn :disabled="busy" @click="resetPreview">{{ t('common.cancel') }}</v-btn>
          <v-btn color="primary" variant="flat" :loading="busy" @click="confirm">
            {{ t('managed.ack') }} ({{ preview.count }})
          </v-btn>
        </template>
        <v-btn v-else color="primary" variant="tonal" :disabled="!selected.length || busy" @click="prepare">
          {{ t('managed.review') }} ({{ selected.length }})
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { getUserSetting, setUserSetting } from '../lib/viewerHelpers'
import ManagedControls from './ManagedControls.vue'

defineProps({ canAck: Boolean })
const emit = defineEmits(['close'])
const { t, locale } = useI18n()
const states = ['active', 'acknowledged', 'returned']
const date = value => new Date(value).toLocaleString(locale.value)
const data = shallowRef(null)
const selected = ref([])
const preview = shallowRef(null)
const receipt = shallowRef(null)
const error = ref('')
const busy = ref(false)
const lifetime = new AbortController()
const blocked = ref(false)
const binding = d => JSON.stringify([d.route, d.group1, d.position, d.output])
const preferred = ref(getUserSetting('managedAudioDesk'))
const armed = shallowRef(null)
const liveTone = ref(null)
let monitor
function disarm() {
  monitor?.abort()
  monitor = null
  armed.value = null
  liveTone.value = null
}
function arm(desk) {
  stopSound()
  disarm()
  blocked.value = false
  const controller = new AbortController()
  monitor = controller
  const key = binding(desk)
  preferred.value = key
  setUserSetting('managedAudioDesk', key)
  armed.value = desk
  let timer, player, generation, next = 0
  controller.signal.addEventListener('abort', () => {
    clearTimeout(timer)
    player?.pause()
  })
  function failed() {
    if (controller.signal.aborted) return
    disarm()
    blocked.value = true
  }
  async function poll() {
    try {
      const result = await request('audio', {}, controller.signal)
      if (controller.signal.aborted) return
      const state = result.audio?.find(d => binding(d) === key)
      if (!state || result.audioUnavailable) return failed()
      const tone = state.point.beepType
      liveTone.value = tone
      if (!tone || generation !== state.generation) {
        player?.pause()
        player = null
        next = 0
        generation = state.generation
      }
      if (tone && performance.now() >= next && (!player || player.ended)) {
        player = new Audio(tone === 2 ? '/sounds/critical.wav' : '/sounds/noncritical.wav')
        const current = player
        current.onerror = () => { if (player === current) failed() }
        next = performance.now() + (tone === 2 ? 1000 : 3000)
        await Promise.race([current.play(), new Promise((_, reject) =>
          AbortSignal.timeout(3000).addEventListener('abort', reject, { once: true }))])
      }
      if (player && !player.ended && performance.now() > next + 3000) return failed()
      if (!controller.signal.aborted) timer = setTimeout(poll, 500)
    } catch { failed() }
  }
  poll()
}
let sound
function stopSound() {
  sound?.pause()
  sound = null
}
async function play(desk) {
  stopSound()
  blocked.value = false
  const player = new Audio(desk.point.beepType === 2 ? '/sounds/critical.wav' : '/sounds/noncritical.wav')
  sound = player
  try {
    await player.play()
  } catch {
    if (sound === player) blocked.value = true
  }
}
function control(body) {
  return run(async () => {
    await request('control', body)
    resetPreview()
    data.value = null
    if (!lifetime.signal.aborted) data.value = await request('overview')
  })
}
function silence({ route, generation }) {
  return run(async () => {
    await request('silence', { route, generation })
    resetPreview()
    data.value = null
    if (!lifetime.signal.aborted) data.value = await request('overview')
  })
}
const total = computed(() => data.value.summary.reduce(
  (sum, row) => sum + row.active + row.acknowledged + row.returned, 0))
const reviewed = computed(() => data.value.items.filter(row => selected.value.includes(row.id)))
const visible = computed(() => preview.value ? reviewed.value : data.value.items)

function resetPreview() {
  preview.value = null
  selected.value = []
  error.value = ''
}

async function request(op, body = {}, signal = lifetime.signal) {
  const response = await fetch('/Invoke/auth/managedAlarms/' + op, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(op === 'audio' ? 3000 : 10000)]),
  })
  const result = await response.json()
  if (result.ok === false && !result.code) throw new Error('FORBIDDEN')
  if (!response.ok || result.error) throw new Error(result.code)
  return result
}

async function run(action) {
  if (busy.value) return
  stopSound()
  blocked.value = false
  busy.value = true
  error.value = ''
  receipt.value = null
  try {
    await action()
  } catch (e) {
    if (lifetime.signal.aborted) return
    if (e.message === 'INVALID_INPUT') {
      error.value = t('issues.invalid')
    } else if (e.message === 'AUDIO_UNAVAILABLE') {
      data.value = null
      resetPreview()
      error.value = t('managed.audioUnavailable')
    } else if (['FORBIDDEN', 'DISABLED', 'STALE', 'STALE_OWNER', 'UNAVAILABLE_TARGET',
      'EXPIRED', 'UNKNOWN_SNAPSHOT'].includes(e.message)) {
      data.value = null
      resetPreview()
      error.value = t(e.message === 'FORBIDDEN' ? 'issues.denied' : 'managed.changed')
    } else {
      // Keep the exact snapshot for a retry if the receipt was lost.
      error.value = t('tabularViewer.serverFail')
    }
  } finally {
    busy.value = false
  }
}

function refresh() {
  return run(async () => {
    resetPreview()
    data.value = null
    data.value = await request('overview')
  })
}
function prepare() {
  return run(async () => {
    const targets = reviewed.value.map(({ id, version, epoch }) => ({ id, version, epoch }))
    preview.value = await request('prepare', { targets })
  })
}
function confirm() {
  return run(async () => {
    const result = await request('ack', { snapshot: preview.value.snapshot })
    resetPreview()
    data.value = null
    receipt.value = result
    if (!lifetime.signal.aborted) data.value = await request('overview')
  })
}
onMounted(refresh)
onUnmounted(() => { disarm(); stopSound(); lifetime.abort() })
</script>

<style scoped>
.managed-panel { overflow-wrap: anywhere; }
.counts { width: 100%; border-collapse: collapse; font-size: .875rem; table-layout: fixed; }
.counts th, .counts td { padding: .4rem; text-align: start; }
.counts thead { background: rgba(var(--v-theme-primary), .1); }
.occurrence { padding-block: .8rem; border-top: 1px solid rgba(var(--v-theme-on-surface), .2); }
.occurrence p { white-space: pre-line; }
.occurrence input { width: 1.4rem; height: 1.4rem; cursor: pointer; }
.priority { font-weight: bold; color: rgb(var(--v-theme-primary)); }
</style>
