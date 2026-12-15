<template>
  <main class="issue-workspace" :dir="dir"
    ><div class="wrap">
      <header class="bar"
        ><h1>{{ tr('title') }}</h1
        ><v-spacer />
        <router-link v-if="access.manage" to="/alarm-issues">{{
          label('title')
        }}</router-link></header
      >
      <v-alert v-if="error" type="warning">{{ error }}</v-alert>
      <v-progress-linear v-if="busy" indeterminate />
      <template v-if="!selected">
        <form class="bar filters" @submit.prevent="load(0, true)">
          <v-text-field
            v-model.trim="station"
            :label="label('group1')"
            maxlength="256"
            hide-details
          />
          <v-text-field
            v-model.trim="position"
            :label="$t('managed.position')"
            maxlength="256"
            hide-details
          />
          <v-btn type="submit" :disabled="busy">{{
            $t('common.refresh')
          }}</v-btn>
        </form>
        <section class="panel">
          <v-table
            ><thead
              ><tr
                ><th>{{ label('group1') }} · {{ $t('managed.position') }}</th
                ><th>{{ label('evidence') }}</th
                ><th>{{ tr('flood') }}</th
                ><th>{{ $t('register.unknown') }}</th
                ><th></th></tr
            ></thead>
            <tbody
              ><tr v-for="c in page.items" :key="c._id"
                ><td>{{ c.group1 }} · {{ c.position }}</td>
                <td
                  >{{ date(c.begin) }} – {{ date(c.end) }}<br /><small
                    >{{ c.version }} · {{ c.watermark.stream }} #{{
                      c.watermark.offset
                    }}
                    · {{ c._id.slice(0, 10) }}</small
                  ></td
                >
                <td>{{ percent(c.workload.floodPercent) }}</td><td
                  >{{ c.coverage.unknownMs }} ms</td
                >
                <td
                  ><v-btn :disabled="busy" @click="open(c._id, 0)">{{
                    label('open')
                  }}</v-btn></td
                ></tr
              ></tbody
            ></v-table
          >
        </section>
      </template>
      <template v-else>
        <div class="bar">
          <v-btn :disabled="busy" @click="selected = null">{{
            label('prev')
          }}</v-btn>
          <h2>{{ selected.group1 }} · {{ selected.position }}</h2
          ><v-spacer />
          <v-btn
            v-if="access.manage && access.register"
            :disabled="busy"
            @click="download(true)"
            >{{ tr('audit') }}</v-btn
          >
          <v-btn :disabled="busy" @click="download(false)">{{
            $t('secEvents.exportCsv')
          }}</v-btn>
        </div>
        <p
          >{{ date(selected.begin) }} – {{ date(selected.end) }} ·
          {{ selected.version }} · {{ selected.watermark.stream }} #{{
            selected.watermark.offset
          }}</p
        >
        <small>{{ selected._id }}</small>
        <div class="stats my-4">
          <div class="panel" v-for="[name, value] in metrics" :key="name"
            ><small>{{ name }}</small
            ><strong>{{ value }}</strong></div
          >
        </div>
        <section class="panel">
          <h2>{{ tr('presentations') }}</h2>
          <v-table
            ><thead
              ><tr
                ><th>{{ label('evidence') }}</th
                ><th>{{ tr('presentations') }}</th
                ><th></th></tr
            ></thead>
            <tbody
              ><tr v-for="row in detail.items" :key="row.offset">
                <td>{{ date(row.fact.at) }} · #{{ row.offset }}</td
                ><td>{{ row.fact.occurrence }} · {{ row.fact.generation }}</td>
                <td
                  ><v-btn
                    v-if="access.manage && access.report"
                    :disabled="busy"
                    @click="selectRow(row)"
                    >{{ label('report') }}</v-btn
                  ></td
                >
              </tr></tbody
            ></v-table
          >
        </section>
      </template>
      <p v-if="!current.items.length && !busy && !error">{{
        $t('tabularViewer.noData')
      }}</p>
      <div class="bar"
        ><v-btn :disabled="busy || !current.skip" @click="move(-size)">{{
          label('prev')
        }}</v-btn>
        <span>{{ 1 + current.skip / size }}</span>
        <v-btn :disabled="busy || !current.more" @click="move(size)">{{
          label('next')
        }}</v-btn></div
      >
      <v-dialog :model-value="!!target" max-width="480" persistent>
        <v-card v-if="target" :title="label('report')"
          ><v-card-text>
            <p>{{ target.fact.occurrence }} · {{ date(target.fact.at) }}</p>
            <p class="mb-3">{{ label('independent') }}</p>
            <v-textarea
              v-model="note"
              :label="label('comment')"
              maxlength="2000"
              :disabled="busy"
            />
            <v-alert v-if="error" type="warning">{{
              error
            }}</v-alert> </v-card-text
          ><v-card-actions
            ><v-btn :disabled="busy" @click="target = null">{{
              $t('common.cancel')
            }}</v-btn>
            <v-btn color="primary" :disabled="busy" @click="report">{{
              $t('common.confirm')
            }}</v-btn></v-card-actions
          ></v-card
        >
      </v-dialog>
    </div></main
  >
</template>
<script setup>
  import { computed, inject, ref, onMounted } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useRouter } from 'vue-router'
  import { useIssues } from '../lib/alarmIssues'
  import '../styles/alarmIssues.css'
  const { api, label, dir, date, error, fail } = useIssues('alarmPerformance')
  const access = inject('issueAccess')
  const router = useRouter()
  const { t } = useI18n()
  const tr = (k) => t('performance.' + k)
  const busy = ref(false),
    station = ref(''),
    position = ref(''),
    note = ref(''),
    target = ref(null)
  const size = 20
  const page = ref({ items: [], skip: 0 }),
    detail = ref(null),
    selected = ref(null)
  const current = computed(() => (selected.value ? detail.value : page.value))
  const percent = (n) => (n == null ? '—' : n.toFixed(1) + '%')
  const metrics = computed(() => {
    const { coverage, workload, cycles, acknowledgement, impairments } =
      selected.value
    return [
      [tr('eligible') + ' · 10 min', workload.tenMinutes.count],
      [tr('flood'), percent(workload.floodPercent)],
      [t('register.unknown') + ' · ms', coverage.unknownMs],
      [tr('presentations') + ' · P95 / 10 min', workload.tenMinutes.p95 ?? '—'],
      [t('register.recurring'), cycles.repeats],
      [t('register.fleeting'), cycles.fleeting],
      [t('register.standing'), cycles.standing],
      [tr('delay') + ' · P95 (ms)', acknowledgement.delayMs.p95 ?? '—'],
      [tr('delay') + ' · ' + t('register.unknown'), acknowledgement.unknown],
      [label('impairments'), percent(impairments.percent)],
    ]
  })
  async function run(fn) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      await fn()
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  let filters = {}
  function load(skip, refresh = false) {
    return run(async () => {
      const query =
        refresh ?
          {
            group1: station.value || undefined,
            position: position.value || undefined,
          }
        : filters
      page.value = {
        ...(await api('summary', { ...query, skip, limit: size })),
        skip,
      }
      filters = query
    })
  }
  function open(calculationId, skip) {
    return run(async () => {
      const result = await api('detail', { calculationId, skip, limit: size })
      detail.value = { ...result, skip }
      selected.value = result.calculation
    })
  }
  function move(delta) {
    const skip = current.value.skip + delta
    return selected.value ? open(selected.value._id, skip) : load(skip)
  }
  function download(audit) {
    return run(async () => {
      const calculationId = selected.value._id
      const result = await api(audit ? 'audit' : 'export', { calculationId })
      const data = audit ? JSON.stringify(result) : result.csv
      const type = audit ? 'application/json' : 'text/csv;charset=utf-8'
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([data], { type }))
      a.download =
        audit ?
          'audit-' + calculationId + '.json'
        : 'performance-' + calculationId + '.csv'
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    })
  }
  function selectRow(row) {
    target.value = row
    note.value = ''
    error.value = ''
  }
  function report() {
    return run(async () => {
      const receipt = await api('handoff', {
        calculationId: selected.value._id,
        offset: target.value.offset,
        note: note.value,
      })
      await router.push('/alarm-issues/' + receipt.issueId)
    })
  }
  onMounted(() => load(0, true))
</script>
