<template>
  <main class="issue-workspace" :dir="dir">
    <div class="wrap">
      <div class="bar">
        <router-link
          :to="{ path: '/alarm-register', query: { station: group1 } }"
          >{{ tr('title') }}</router-link
        >
        <small>{{ group1 }} · {{ definitionId }}</small>
        <v-spacer /><v-btn variant="tonal" :loading="busy" @click="load()">{{
          $t('common.refresh')
        }}</v-btn>
      </div>
      <v-alert v-if="error" type="warning" class="mb-3">{{ error }}</v-alert>
      <template v-if="head">
        <h1
          >{{ head.source.tag }} · {{ head.condition }}
          <v-chip color="primary"
            >{{ tr(head.state) }} · v{{ head.version }}</v-chip
          ></h1
        >
        <div class="bar">
          <small>{{ tr('legacy') }}</small><v-spacer />
          <v-btn
            v-for="a in detail.allowed.filter((a) => a !== 'restore')"
            :key="a"
            color="primary"
            :disabled="busy"
            :variant="a === 'reject' ? 'outlined' : 'tonal'"
            @click="open(a)"
            >{{ tr(a) }}</v-btn
          >
        </div>
        <v-alert
          v-if="detail.missing.length"
          variant="tonal"
          type="warning"
          class="mb-4"
          >{{ tr('diagnostics') }} ·
          {{ detail.missing.map(tr).join(' · ') }}</v-alert
        >
        <div class="columns"
          ><div>
            <section class="panel">
              <h2>{{ tr('comparison') }}</h2>
              <v-table density="compact" class="comparison">
                <thead
                  ><tr
                    ><th>{{ tr('conditions') }}</th
                    ><th v-for="col in columns" :key="col.name"
                      >{{ tr(col.name) }}
                      {{ col.row ? 'v' + col.row.version : '—' }}</th
                    ></tr
                  ></thead
                >
                <tbody>
                  <tr
                    v-for="k in ['threshold', 'unit', 'hysteresis', ...fields]"
                    :key="k"
                  >
                    <th>{{ tr(k) }}</th>
                    <td
                      v-for="col in columns"
                      :key="col.name"
                      :class="{
                        'text-primary':
                          col.name === 'proposed' &&
                          detail.approved &&
                          value(head, k) !== value(detail.approved, k),
                      }"
                      >{{ value(col.row, k) }}
                      <small
                        v-if="
                          ['philosophy', 'response'].includes(k) &&
                          col.row?.[k + 'Version']
                        "
                      >
                        · v{{ col.row[k + 'Version'] }}</small
                      >
                    </td>
                  </tr>
                </tbody>
              </v-table>
              <router-link
                v-if="access.manage && head.issueId"
                :to="'/alarm-issues/' + head.issueId"
                >{{ head.content.issueRef }} ↗</router-link
              >
            </section>
            <section class="panel">
              <h2>{{ label('history') }}</h2>
              <article
                v-for="r in detail.history"
                :key="r.version"
                class="entry"
              >
                <strong
                  >v{{ r.version }} · {{ tr(r.action) }} ·
                  {{ r.actorName }}</strong
                >
                <small>{{ date(r.updatedAt) }}</small>
                <p>{{ r.reason }}</p>
                <v-btn variant="text" size="small" @click="selected = r">{{
                  tr('comparison')
                }}</v-btn>
                <v-btn
                  v-if="
                    r.version < head.version &&
                    detail.allowed.includes('restore')
                  "
                  size="small"
                  variant="tonal"
                  :disabled="busy"
                  @click="open('restore', r)"
                  >{{ tr('restore') }}</v-btn
                >
              </article>
              <v-btn
                v-if="detail.history.at(-1)?.version > 1"
                :loading="busy"
                @click="load(detail.history.at(-1).version)"
                >{{ label('next') }}</v-btn
              >
            </section>
          </div>
          <aside>
            <section class="panel">
              <h2>{{ tr('assess') }}</h2>
              <form @submit.prevent="assess">
                <v-text-field
                  v-for="k in ['begin', 'end']"
                  :key="k"
                  v-model="window[k]"
                  :disabled="busy"
                  required
                  type="datetime-local"
                  :label="
                    $t('alarmsViewer.hist.' + (k === 'begin' ? 'from' : 'to'))
                  "
                />
                <v-text-field
                  v-for="k in ['briefSeconds', 'repeatSeconds']"
                  :key="k"
                  v-model.number="window[k]"
                  :disabled="busy"
                  required
                  type="number"
                  min="1"
                  max="86400"
                  :label="tr(k)"
                />
                <v-btn type="submit" :loading="busy" color="primary">{{
                  $t('alarmsViewer.hist.find')
                }}</v-btn>
              </form>
              <template v-if="result">
                <p class="mt-4"
                  >{{ result.source }} · {{ date(result.begin) }} –
                  {{ date(result.end) }}</p
                >
                <dl class="my-4"
                  ><template
                    v-for="k in [
                      'count',
                      'perHour',
                      'standing',
                      'fleeting',
                      'recurring',
                      'unknown',
                    ]"
                    :key="k"
                    ><dt>{{ tr(k) }}</dt
                    ><dd>{{ result[k] }}</dd></template
                  ></dl
                >
                <v-alert variant="tonal" type="info"
                  >{{ label('coverage') }} {{ tr('retained') }}</v-alert
                >
                <router-link
                  v-if="receipt"
                  :to="'/alarm-issues/' + receipt.issueId"
                  >{{ receipt.ref }} ↗</router-link
                >
                <v-btn
                  v-else-if="
                    access.manage && access.report && result.occurrenceId
                  "
                  variant="tonal"
                  class="mt-3"
                  :loading="busy"
                  @click="handoff"
                  >{{ label('report') }}</v-btn
                >
              </template>
            </section>
          </aside></div
        >
      </template>
    </div>
    <v-dialog v-model="dialog" :persistent="busy" max-width="700"
      ><v-card class="pa-5" :dir="dir" style="overflow: auto">
        <h2 class="text-title-large mb-3"
          >{{ tr(action) }} · {{ head?.source.tag }}
          {{ restore ? 'v' + restore.version : '' }}</h2
        >
        <form @submit.prevent="apply">
          <template v-if="action === 'save'">
            <template v-for="k in fields" :key="k">
              <v-select
                v-if="k === 'philosophy'"
                v-model="form.philosophyVersion"
                :label="tr(k)"
                clearable
                :items="
                  detail.policy ?
                    [
                      {
                        value: detail.policy.version,
                        title:
                          'v' +
                          detail.policy.version +
                          ' · ' +
                          detail.policy.policy,
                      },
                    ]
                  : []
                "
              />
              <v-select
                v-else-if="k === 'suppression'"
                v-model="form[k]"
                :label="tr(k)"
                :items="
                  [true, false].map((value) => ({
                    value,
                    title: t('common.' + value),
                  }))
                "
              />
              <v-text-field
                v-else-if="k === 'expiresAt'"
                v-model="form[k]"
                type="datetime-local"
                :label="tr(k)"
                clearable
              />
              <v-text-field
                v-else-if="['seconds', 'testDays', 'priority'].includes(k)"
                v-model.number="form[k]"
                type="number"
                :min="k === 'priority' ? 0 : 1"
                :max="k === 'priority' ? 9 : undefined"
                :label="tr(k)"
              />
              <v-textarea
                v-else
                v-model="form[k]"
                rows="2"
                :maxlength="k === 'issueRef' ? 80 : 2000"
                :label="tr(k)"
              />
            </template>
          </template>
          <v-textarea
            v-model="reason"
            required
            maxlength="2000"
            rows="2"
            :label="label('reason')"
          />
          <v-alert v-if="error" type="warning">{{ error }}</v-alert>
          <v-card-actions
            ><v-btn :disabled="busy" @click="dialog = false">{{
              $t('common.cancel')
            }}</v-btn
            ><v-btn
              type="submit"
              color="primary"
              :loading="busy"
              :disabled="!reason.trim()"
              >{{ $t('common.confirm') }}</v-btn
            ></v-card-actions
          >
        </form>
      </v-card></v-dialog
    >
  </main>
</template>
<script setup>
  import { ref, inject, computed, watch } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useRoute } from 'vue-router'
  import { useIssues } from '../lib/alarmIssues'
  import '../styles/alarmIssues.css'
  const access = inject('issueAccess')
  const route = useRoute()
  const { api, error, fail, label, date, dir } = useIssues('alarmRegister')
  const { t, te } = useI18n()
  const tr = (k) => (te('register.' + k) ? t('register.' + k) : label(k))
  const group1 = route.query.station,
    definitionId = route.params.id
  const context = { group1, definitionId }
  const detail = ref(null),
    head = computed(() => detail.value?.head),
    busy = ref(false)
  const dialog = ref(false),
    action = ref('save'),
    reason = ref(''),
    form = ref({}),
    restore = ref(null),
    selected = ref(null)
  const fields = [
    'philosophy',
    'cause',
    'consequence',
    'response',
    'seconds',
    'priority',
    'rationale',
    'classification',
    'routing',
    'testDays',
    'suppression',
    'exceptions',
    'issueRef',
    'impact',
    'test',
    'restoration',
    'expiresAt',
  ]
  const columns = computed(() =>
    ['effective', 'proposed', 'approved', 'staged']
      .map((name) => ({
        name,
        row: name === 'proposed' ? head.value : detail.value[name],
      }))
      .concat(selected.value ? [{ name: 'history', row: selected.value }] : [])
  )
  function value(row, k) {
    const v = fields.includes(k) ? row?.content[k] : row?.source[k]
    if (typeof v === 'boolean') return t('common.' + v)
    if (k === 'expiresAt') return date(v)
    return v == null || v === '' ? '—' : v
  }
  function local(d) {
    if (!d) return ''
    const stamp = new Date(d)
    return new Date(+stamp - stamp.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16)
  }
  const window = ref({
    begin: local(Date.now() - 86400000),
    end: local(Date.now()),
    briefSeconds: 10,
    repeatSeconds: 60,
  })
  const result = ref(null),
    receipt = ref(null)
  watch(
    window,
    () => {
      result.value = null
      receipt.value = null
    },
    { deep: true }
  )
  async function load(before) {
    busy.value = true
    error.value = ''
    try {
      const fresh = await api('get', {
        ...context,
        before,
        compare:
          route.query.revision ? Number(route.query.revision) : undefined,
      })
      if (before) {
        if (fresh.head.version !== head.value.version)
          throw new Error('CONFLICT')
        detail.value.history.push(...fresh.history)
      } else {
        detail.value = fresh
        selected.value = fresh.compared
        result.value = receipt.value = null
      }
    } catch (e) {
      fail(e)
      detail.value = null
    } finally {
      busy.value = false
    }
  }
  function open(a, r) {
    action.value = a
    restore.value = r
    reason.value = ''
    error.value = ''
    form.value = {
      ...head.value.content,
      philosophyVersion: head.value.philosophyVersion ?? null,
      expiresAt: local(head.value.content.expiresAt),
    }
    dialog.value = true
  }
  async function apply() {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      const body = {
        ...context,
        version: head.value.version,
        reason: reason.value,
      }
      if (action.value === 'restore')
        body.restoreVersion = restore.value.version
      if (action.value === 'save') {
        body.content = { ...form.value }
        for (const key of ['priority', 'seconds', 'testDays'])
          body.content[key] =
            body.content[key] == null || body.content[key] === '' ?
              null
            : Number(body.content[key])
        if (form.value.expiresAt)
          body.content.expiresAt = new Date(form.value.expiresAt).toISOString()
      }
      await api(action.value, body)
      dialog.value = false
      await load()
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  async function assess() {
    busy.value = true
    error.value = ''
    receipt.value = result.value = null
    try {
      const q = {
        ...window.value,
        briefSeconds: Number(window.value.briefSeconds),
        repeatSeconds: Number(window.value.repeatSeconds),
        begin: new Date(window.value.begin).toISOString(),
        end: new Date(window.value.end).toISOString(),
      }
      const sample = await api('assess', { ...context, ...q })
      if (head.value.version !== sample.version) throw new Error('CONFLICT')
      result.value = sample
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  async function handoff() {
    busy.value = true
    error.value = ''
    try {
      receipt.value = await api('handoff', { ...context, ...result.value })
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  load()
</script>
<style scoped>
  .comparison :is(td, th) {
    min-width: 120px;
    white-space: pre-wrap;
    vertical-align: top;
    padding-block: 8px !important;
  }
</style>
