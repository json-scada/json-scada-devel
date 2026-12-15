<template>
  <main class="issue-workspace" :dir="dir">
    <div class="wrap">
      <div class="bar">
        <router-link to="/alarm-issues">{{ label('title') }}</router-link>
        <small>/ {{ issue?.ref }}</small
        ><v-spacer />
        <v-btn :loading="busy" variant="tonal" @click="refresh">{{
          $t('common.refresh')
        }}</v-btn>
      </div>
      <v-alert v-if="error" type="warning" class="mb-3">{{ error }}</v-alert>
      <template v-if="issue">
        <h1
          >{{ issue.tag }}
          <v-chip color="primary">{{ label(issue.status) }}</v-chip></h1
        >
        <div class="bar">
          <small
            >{{ issue.group1 }} · {{ category(issue.category) }} ·
            {{ date(issue.createdAt) }}</small
          >
          <v-spacer />
          <v-btn
            v-for="a in issue.allowed"
            :key="a"
            :disabled="busy"
            :variant="
              ['comment', 'return', 'link', 'assign'].includes(a) ? 'tonal' : (
                'flat'
              )
            "
            color="primary"
            @click="open(a)"
            >{{ label(a) }}</v-btn
          >
        </div>
        <div class="columns">
          <div>
            <section class="panel">
              <h2>{{ label('evidence') }} · {{ evidence.total }}</h2>
              <v-alert
                v-if="evidence.coverage === 'incomplete'"
                type="warning"
                >{{ label('missing') }}</v-alert
              >
              <article v-for="e in evidence.items" :key="e._id" class="entry">
                <strong
                  >{{ e.snapshot.tag }} · {{ e.snapshot.alarmText }}
                  {{ e.snapshot.valueString ?? e.snapshot.value }}</strong
                >
                <div
                  ><small
                    >{{ date(e.observedAt) }} · {{ e.occurrenceId }} ·
                    {{ category(e.category) }}</small
                  ></div
                >
                <template v-if="e.performance">
                  <p
                    >{{ e.performance.position }} ·
                    {{ e.performance.version }} ·
                    {{ date(e.performance.begin) }} –
                    {{ date(e.performance.end) }}</p
                  >
                  <small
                    >{{ e.performance.watermark.stream }} #{{
                      e.performance.watermark.offset
                    }}
                    · {{ e.performance._id }}</small
                  >
                  <p
                    >{{ $t('performance.presentations') }} ·
                    {{ e.performance.presentation.fact.occurrence }} ·
                    {{ e.performance.presentation.fact.generation }} · #{{
                      e.performance.presentation.offset
                    }}</p
                  >
                  <p
                    >{{ $t('performance.flood') }} ·
                    {{
                      e.performance.workload.floodPercent == null ?
                        '—'
                      : e.performance.workload.floodPercent.toFixed(1) + '%'
                    }}
                    · {{ $t('register.unknown') }} ·
                    {{ e.performance.coverage.unknownMs }} ms</p
                  >
                </template>
                <template v-else-if="e.assessment">
                  <router-link
                    v-if="access.register"
                    :to="{
                      path: '/alarm-register/' + e.assessment.definitionId,
                      query: {
                        station: e.group1,
                        revision: e.assessment.version,
                      },
                    }"
                  >
                    {{ $t('register.title') }} · v{{ e.assessment.version }} ↗
                  </router-link>
                  <p
                    >{{ e.assessment.source }} ·
                    {{ date(e.assessment.begin) }} –
                    {{ date(e.assessment.end) }}</p
                  >
                  <dl
                    ><template
                      v-for="k in [
                        'count',
                        'perHour',
                        'standing',
                        'fleeting',
                        'recurring',
                        'unknown',
                        'briefSeconds',
                        'repeatSeconds',
                      ]"
                      :key="k"
                    >
                      <dt>{{ $t('register.' + k) }}</dt><dd>{{
                        e.assessment[k]
                      }}</dd>
                    </template></dl
                  >
                  <small
                    >{{ label('coverage') }}
                    {{ $t('register.retained') }}</small
                  >
                </template>
                <ObservationChart
                  v-else-if="e.observation"
                  :sample="e.observation"
                />
                <small v-else>{{ label('missing') }}</small>
              </article>
              <v-btn
                v-if="evidence.items.length < evidence.total"
                :disabled="busy"
                @click="more('evidence')"
                >{{ label('next') }}</v-btn
              >
            </section>
            <section v-if="issue.comparison" class="panel">
              <h2>{{ label('verifying') }}</h2>
              <template v-for="period in ['before', 'after']" :key="period">
                <h3 class="text-title-small mt-4">{{ label(period) }}</h3>
                <ObservationChart
                  v-if="issue[period]"
                  :sample="issue[period]"
                  :peak="peak"
                />
                <p v-else>{{ label('missing') }}</p>
              </template>
              <v-alert class="mt-4" variant="tonal" type="info">{{
                label('coverage')
              }}</v-alert>
            </section>
            <section class="panel">
              <h2>{{ label('history') }}</h2>
              <article v-for="h in history.items" :key="h._id" class="entry">
                <router-link
                  v-if="h.action === 'duplicateAdded'"
                  :to="'/alarm-issues/' + h.reason.slice(3).toLowerCase()"
                  >{{ h.reason }} ↗
                </router-link>
                <strong>{{
                  label(h.action === 'duplicateAdded' ? 'link' : h.action)
                }}</strong>
                · {{ h.actorName || h.actor }}
                <div
                  ><small
                    >{{ date(h.at) }} · {{ label(h.to) }} · v{{
                      h.version
                    }}</small
                  ></div
                >
                <p
                  v-if="h.action !== 'duplicateAdded'"
                  style="white-space: pre-wrap"
                  >{{ h.reason }}</p
                >
                <dl class="mt-2">
                  <template v-for="key in details" :key="key">
                    <template v-if="h.fields[key]"
                      ><dt>{{ label(key) }}</dt
                      ><dd>{{ format(h.fields, key) }}</dd></template
                    >
                  </template>
                </dl>
              </article>
              <v-btn
                v-if="history.items.length < history.total"
                :disabled="busy"
                @click="more('history')"
                >{{ label('next') }}</v-btn
              >
            </section>
          </div>
          <aside>
            <section class="panel">
              <h2>{{ label('ref') }}</h2>
              <dl>
                <template v-for="key in details" :key="key">
                  <template v-if="issue[key]"
                    ><dt>{{ label(key) }}</dt
                    ><dd>{{ format(issue, key) }}</dd></template
                  >
                </template>
              </dl>
              <router-link
                v-if="issue.parentId"
                :to="'/alarm-issues/' + issue.parentId"
                >{{ label('link') }} ↗</router-link
              >
            </section>
          </aside>
        </div>
      </template>
    </div>
    <v-dialog v-model="dialog" :persistent="busy" max-width="580">
      <v-card :dir="dir" class="pa-5" style="overflow: auto">
        <h2 class="text-title-large mb-4"
          >{{ label(action) }} · {{ issue?.tag }}</h2
        >
        <form @submit.prevent="submit">
          <v-select
            v-if="action === 'close'"
            v-model="form.disposition"
            :label="label('disposition')"
            :items="choices(['verified', 'administrative'])"
          />
          <template v-for="key in keys" :key="key">
            <v-select
              v-if="['owner', 'reviewer'].includes(key)"
              v-model="form[key]"
              :label="label(key)"
              :items="users.filter((u) => u[key])"
              item-title="username"
              item-value="id"
            />
            <v-select
              v-else-if="key === 'route'"
              v-model="form[key]"
              :label="label(key)"
              :items="choices(routes)"
            />
            <v-select
              v-else-if="key === 'parentId'"
              v-model="form[key]"
              :label="label('link')"
              :items="parents"
              item-title="ref"
              item-value="_id"
            />
            <v-text-field
              v-else-if="times.includes(key)"
              v-model="form[key]"
              type="datetime-local"
              required
              :label="label(key)"
            />
            <v-textarea
              v-else
              v-model="form[key]"
              required
              rows="2"
              :maxlength="limit(key)"
              :label="label(key)"
            />
          </template>
          <template
            v-if="action === 'close' && form.disposition === 'verified'"
          >
            <v-checkbox
              v-model="form.coverageComplete"
              :label="label('coverageComplete')"
              hide-details
            />
            <v-checkbox
              v-model="form.passed"
              :label="label('passed')"
              hide-details
            />
          </template>
          <v-alert v-if="error" type="warning" class="mb-3">{{
            error
          }}</v-alert>
          <div class="d-flex justify-end ga-2">
            <v-btn :disabled="busy" @click="dialog = false">{{
              $t('common.cancel')
            }}</v-btn>
            <v-btn
              type="submit"
              color="primary"
              :disabled="!valid"
              :loading="busy"
              >{{ $t('common.save') }}</v-btn
            >
          </div>
        </form>
      </v-card>
    </v-dialog>
  </main>
</template>
<script setup>
  import { ref, computed, inject } from 'vue'
  import { useRoute } from 'vue-router'
  import { useIssues } from '../lib/alarmIssues'
  import ObservationChart from './ObservationChart.vue'
  import '../styles/alarmIssues.css'
  const access = inject('issueAccess')
  const issueId = useRoute().params.id
  const { api, label, date, fail, error, dir, category } = useIssues()
  const issue = ref(null),
    history = ref({}),
    evidence = ref({}),
    busy = ref(false)
  const peak = computed(() =>
    Math.max(
      1,
      ...(issue.value.before?.bins || []),
      ...(issue.value.after?.bins || [])
    )
  )
  const dialog = ref(false),
    form = ref({}),
    users = ref([]),
    parents = ref([]),
    action = ref('comment')
  const assignments = ['owner', 'reviewer', 'urgency', 'dueAt']
  const checks = ['continuity', 'delivery', 'impairments']
  const routes = ['maintenance', 'procedure', 'training', 'change']
  const times = ['dueAt', 'beforeEnd', 'begin', 'end', 'reviewAt']
  const details = [
    ...assignments,
    'newEvidence',
    'baseline',
    'finding',
    'criteria',
    'route',
    'workRef',
    'result',
    'test',
    'reviewAt',
    'nextAction',
    'disposition',
    'resolution',
    ...checks,
  ]
  const fields = {
    assign: assignments,
    comment: [],
    link: ['parentId'],
    start: ['baseline'],
    submit: ['finding', 'criteria', 'route'],
    approve: ['workRef'],
    return: ['nextAction'],
    complete: ['result', 'test', 'beforeEnd', 'begin', 'end', 'reviewAt'],
    close: ['resolution'],
    reopen: [...assignments, 'newEvidence'],
  }
  const keys = computed(() => [
    ...fields[action.value],
    ...(form.value.disposition === 'verified' ? checks : []),
    'reason',
  ])
  const valid = computed(
    () =>
      keys.value.every((k) => form.value[k]?.trim()) &&
      (!form.value.owner || form.value.owner !== form.value.reviewer) &&
      (form.value.disposition !== 'verified' ||
        (form.value.passed && form.value.coverageComplete))
  )
  const limit = (k) =>
    k === 'urgency' ? 32
    : k === 'workRef' ? 200
    : checks.includes(k) ? 500
    : 2000
  const choices = (values) =>
    values.map((value) => ({ title: label(value), value }))
  function format(record, key) {
    const value = record[key]
    if (times.includes(key)) return date(value)
    if (
      [...routes, 'verified', 'administrative'].includes(value) &&
      ['route', 'disposition'].includes(key)
    )
      return label(value)
    return record[key + 'Name'] || value
  }
  async function refresh() {
    busy.value = true
    error.value = ''
    try {
      const current = await api('get', { issueId })
      const [events, sources] = await Promise.all(
        ['history', 'evidence'].map((op) => api(op, { issueId, limit: 10 }))
      )
      if (events.items[0]?.version !== current.version)
        throw new Error('CONFLICT')
      history.value = events
      evidence.value = sources
      issue.value = current
    } catch (e) {
      issue.value = null
      fail(e)
    } finally {
      busy.value = false
    }
  }
  async function more(operation) {
    busy.value = true
    const list = operation === 'history' ? history.value : evidence.value
    try {
      const page = await api(operation, {
        issueId,
        limit: 10,
        skip: list.items.length,
      })
      if (page.total !== list.total) throw new Error('CONFLICT')
      list.items.push(...page.items)
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  async function open(a) {
    action.value = a
    error.value = ''
    form.value = a === 'close' ? { disposition: 'verified' } : {}
    users.value = []
    parents.value = []
    dialog.value = true
    busy.value = true
    try {
      if (['assign', 'reopen'].includes(a))
        users.value = (await api('candidates', { issueId })).items
      if (a === 'link')
        parents.value = (
          await api('list', {
            group1: issue.value.group1,
            openOnly: true,
            limit: 100,
          })
        ).items.filter((x) => x._id !== issueId)
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  async function submit() {
    if (!valid.value || busy.value) return
    busy.value = true
    const a = action.value
    const body = {
      issueId,
      version: issue.value.version,
      action: a,
      ...form.value,
    }
    try {
      for (const key of times)
        if (body[key]) body[key] = new Date(body[key]).toISOString()
      await api(
        ['assign', 'link', 'comment'].includes(a) ? a : 'transition',
        body
      )
      dialog.value = false
      await refresh()
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  refresh()
</script>
