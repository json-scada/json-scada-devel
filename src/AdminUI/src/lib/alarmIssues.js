import { computed, inject, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

export const reportCategories = [
  'repeat',
  'chattering',
  'fleeting',
  'standing',
  'flood',
  'falseAlarm',
  'missingAlarm',
  'delivery',
  'incorrectPriority',
  'incorrectSetpoint',
  'incorrectDescription',
  'operatorResponse',
  'suppressionShelving',
  'instrumentationFault',
  'other',
]

// Each mounted panel owns its requests. No shared cancellation with live polling.
/** @typedef {{issueId:string,version:number,reason:string}} IssueChange */
/** @typedef {{submissionKey:string,occurrenceId:string,category:string,note:string,begin:string,end:string}} IssueReport */
export function useIssues(service = 'alarmIssues') {
  const { t, locale } = useI18n()
  const session = inject('issueAccess').value.session
  const label = (key) => t('issues.' + key)
  const date = (value) =>
    value ? new Date(value).toLocaleString(locale.value) : '—'
  const error = ref('')
  const lifetime = new AbortController()
  onUnmounted(() => lifetime.abort())
  async function api(operation, body = {}, signal) {
    const response = await fetch('/Invoke/auth/' + service + '/' + operation, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Issue-Session': session,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([
        lifetime.signal,
        AbortSignal.timeout(12000),
        ...(signal ? [signal] : []),
      ]),
    })
    const data = await response.json()
    if (!response.ok || data.error !== false)
      throw new Error(data.code || 'UNAVAILABLE')
    return data.result
  }
  function fail(e) {
    if (e.name === 'AbortError') return
    if (e.message === 'AUDIT_LIMIT') {
      error.value = t('performance.auditLimit')
      return
    }
    if (e.message === 'NARROW_WINDOW') {
      error.value = t('alarmsViewer.hist.limited', { n: 5000 })
      return
    }
    const codes = {
      CONFLICT: 'conflict',
      KEY_REUSED: 'conflict',
      FORBIDDEN: 'denied',
      NOT_FOUND: 'missing',
      READ_ONLY: 'denied',
      DISABLED: 'denied',
      ACTION_NOT_ALLOWED: 'denied',
      INCOMPLETE_EVIDENCE: 'missing',
      INVALID_INPUT: 'invalid',
      INVALID_PARENT: 'invalid',
      INVALID_PRINCIPAL: 'invalid',
    }
    error.value = label(codes[e.message] || 'offline')
  }
  const category = (value) =>
    value === 'performance' ? t('performance.title')
    : reportCategories.includes(value) ? label(value)
    : value
  return {
    api,
    label,
    date,
    error,
    fail,
    category,
    dir: computed(() =>
      ['ar', 'fa', 'ps'].includes(locale.value) ? 'rtl' : 'ltr'
    ),
  }
}
