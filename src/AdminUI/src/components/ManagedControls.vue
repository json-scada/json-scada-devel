<template>
  <section class="restrictions" :aria-label="t('issues.impairments')">
    <strong>{{ t('issues.impairments') }}</strong>
    <details v-for="c in controls" :key="c.id" class="binding">
      <summary>
        <bdi>{{ c.group1 }} · {{ c.position }} · {{ c.tag }}</bdi>
        <span v-if="c.shelf">{{ label('shelve') }} · {{ countdown(c.shelf.until) }}</span>
        <span v-if="c.service">{{ label('service') }} · {{ c.service.workRef }}</span>
        <strong v-if="c.service && (c.overdue || now >= Date.parse(c.service.until))" class="text-error">
          {{ t('issues.overdue') }}
        </strong>
        <span v-if="c.mode === 'suppressed'">{{ label('mode') }} · {{ c.source }}</span>
        <span v-if="c.pending">{{ label('pending') }}</span>
        <strong v-if="c.uncertain || c.mode === 'uncertain'" class="text-warning">{{ label('uncertain') }}</strong>
        <span v-if="c.shift">{{ label('handover') }} · {{ c.shift.accepted?.name || '…' }}</span>
      </summary>
      <div class="pa-2">
        <p><bdi>{{ c.id }} · v{{ c.revision }}</bdi></p>
        <p v-if="c.source">{{ label('mode') }} · {{ c.source }} · v{{ c.modeRevision }} · {{ c.mode === 'uncertain' ? label('uncertain') : t('common.' + (c.mode === 'suppressed')) }}</p>
        <p v-if="c.shelf">{{ label('shelve') }} · {{ c.shelf.name }} · {{ c.shelf.reason }} · {{ date(c.shelf.until) }}</p>
        <template v-if="c.service">
          <p>{{ t('issues.owner') }} · {{ c.service.name }} · {{ c.service.reason }}</p>
          <p>{{ label('risk') }} · {{ c.service.risk }}</p>
          <p>{{ label('alternative') }} · {{ c.service.alternative }}</p>
          <p>{{ label('coordination') }} · {{ c.service.coordination }}</p>
          <p>{{ t('issues.reviewAt') }} · {{ date(c.service.until) }}</p>
          <p v-if="c.service.test">{{ t('issues.test') }} · {{ c.service.test.name }} ·
            {{ c.service.test.passed ? '✓' : '✗' }} {{ c.service.test.evidence }}</p>
        </template>
        <p v-if="c.shift">{{ label('handover') }} · {{ c.shift.name }} · {{ c.shift.reason }} → {{ c.shift.accepted?.name || '…' }}</p>
        <div class="d-flex flex-wrap ga-2 mt-2">
          <v-btn v-for="action in c.allowed" :key="action" :disabled="busy" size="small" variant="tonal"
            @click="choose(c, action)">{{ label(action) }}</v-btn>
        </div>
        <form v-if="draft.id === c.id" class="mt-3" @submit.prevent="emit('control', { ...draft })">
          <strong>{{ label(draft.action) }} · {{ c.tag }}</strong>
          <v-text-field v-if="draft.action === 'shelve' || draft.action === 'service'"
            v-model.number="draft.minutes" type="number" required min="1" step="1"
            :max="limit(c)" :label="label('minutes') + ' (1–' + limit(c) + ')'" />
          <v-text-field v-for="field in textFields" :key="field" v-model="draft[field]" required
            maxlength="512" :label="['risk','alternative','coordination'].includes(field) ? label(field) : t('issues.' + field)" />
          <v-checkbox v-if="draft.action === 'test'" v-model="draft.passed" :label="t('issues.passed')" />
          <v-btn type="submit" color="primary" :disabled="busy">{{ t('common.confirm') }}</v-btn>
          <v-btn variant="text" :disabled="busy" @click="draft = {}">{{ t('common.cancel') }}</v-btn>
        </form>
      </div>
    </details>
  </section>
</template>
<script setup>
import { computed, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
const props = defineProps({ controls: Array, busy: Boolean, asOf: String })
const emit = defineEmits(['control'])
const { t, locale } = useI18n()
const label = key => key === 'test' ? t('issues.test') : t('managed.' + key)
const date = value => new Date(value).toLocaleString(locale.value)
const draft = ref({})
const limit = c => draft.value.action === 'shelve' ? c.remaining : c.reviewMinutes
const textFields = computed(() => {
  if (draft.value.action === 'accept') return []
  if (draft.value.action === 'test') return ['evidence']
  if (draft.value.action === 'service') return ['reason','workRef','risk','alternative','coordination']
  return ['reason']
})
function choose({ id, epoch, version }, action) {
  draft.value = { id, epoch, version, action, ...(action === 'test' ? { passed: false } : {}) }
}
// Local display only. The server decides expiry on the next snapshot.
const origin = performance.now()
const now = ref(Date.parse(props.asOf))
const timer = setInterval(() => { now.value = Date.parse(props.asOf) + performance.now() - origin }, 1000)
onUnmounted(() => clearInterval(timer))
function countdown(until) {
  const seconds = Math.ceil((Date.parse(until) - now.value) / 1000)
  return seconds <= 0 ? t('common.refresh') : Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}
</script>
<style scoped>
.restrictions { margin-block: .5rem; }
.binding { border-block-start: 1px solid rgba(var(--v-theme-on-surface),.18); }
summary { cursor:pointer; padding-block:.6rem; }
summary > * { margin-inline-end: .8rem; }
</style>
