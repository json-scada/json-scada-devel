<template>
  <main class="issue-workspace" :dir="dir"
    ><div class="wrap">
      <header class="bar"
        ><h1>{{ tr('title') }}</h1
        ><v-spacer /><router-link v-if="access.manage" to="/alarm-issues">{{
          label('title')
        }}</router-link></header
      >
      <v-alert type="info" variant="tonal">{{ tr('legacy') }}</v-alert>
      <form class="bar filters" @submit.prevent="preview(0)">
        <v-text-field
          v-model="station"
          required
          maxlength="256"
          density="compact"
          hide-details
          variant="outlined"
          :label="label('group1')"
        />
        <v-btn type="submit" color="primary" :loading="busy">{{
          tr('preview')
        }}</v-btn>
      </form>
      <v-alert v-if="error" type="warning">{{ error }}</v-alert>
      <details class="panel" v-if="page && policy">
        <summary
          >{{ tr('philosophy') }} · {{ scope }} · {{ tr('approved') }}
          {{ policy.approved ? 'v' + policy.approved.version : '—' }}</summary
        >
        <div class="bar">
          <v-btn
            v-for="action in policy.allowed"
            :key="action"
            :disabled="busy"
            variant="tonal"
            @click="policyAction = action"
            >{{ tr(action) }}</v-btn
          >
        </div>
        <form v-if="policyAction" @submit.prevent="decide">
          <v-textarea
            v-if="policyAction === 'submit'"
            v-model="policyText"
            :label="tr('philosophy')"
            required
            maxlength="2000"
          />
          <p v-else style="white-space: pre-wrap">{{
            policy.history[0].policy
          }}</p>
          <v-textarea
            v-model="policyReason"
            :label="label('reason')"
            required
            rows="2"
            maxlength="2000"
          />
          <v-btn type="submit" :loading="busy" color="primary"
            >{{ tr(policyAction) }} · {{ $t('common.confirm') }}</v-btn
          >
          <v-btn variant="text" @click="policyAction = ''">{{
            $t('common.cancel')
          }}</v-btn>
        </form>
        <article
          class="entry"
          v-for="record in policy.history"
          :key="record.version"
        >
          <strong
            >v{{ record.version }} · {{ tr(record.state) }} ·
            {{ record.actorName }}</strong
          >
          <small>{{ date(record.at) }} · {{ record.reason }}</small>
          <p style="white-space: pre-wrap">{{ record.policy }}</p>
        </article>
        <v-btn
          v-if="policy.history.at(-1)?.version > 1"
          :disabled="busy"
          @click="morePolicies"
          >{{ label('next') }}</v-btn
        >
      </details>
      <section v-if="page" class="panel">
        <h2>{{ scope }} · {{ page.items.length }} {{ tr('conditions') }}</h2>
        <v-table hover density="comfortable">
          <thead
            ><tr
              ><th>{{ label('tag') }}</th
              ><th>{{ tr('conditions') }}</th
              ><th>{{ label('status') }}</th
              ><th>{{ tr('diagnostics') }}</th
              ><th /></tr
          ></thead>
          <tbody
            ><tr v-for="row in page.items" :key="row.pointKey + row.condition">
              <td
                ><router-link
                  v-if="row.definitionId"
                  :to="link(row.definitionId)"
                  >{{ row.source?.tag || row.previous.tag }}</router-link
                ><strong v-else>{{ row.source?.tag }}</strong
                ><br /><small>#{{ row.pointKey }}</small></td
              >
              <td
                >{{ row.condition }} · {{ row.source?.threshold ?? '—' }}
                {{ row.source?.unit }}
                <div v-for="k in row.changed" :key="k"
                  ><small
                    >{{ k }} · {{ row.previous[k] ?? '—' }} →
                    {{ row.source[k] ?? '—' }}</small
                  ></div
                ></td
              >
              <td
                ><v-chip
                  size="small"
                  :color="row.status === 'unchanged' ? 'default' : 'primary'"
                  >{{ tr(row.status) }}</v-chip
                ><div v-if="row.state"
                  >{{ tr(row.state) }} · v{{ row.version }}</div
                ></td
              >
              <td class="text-warning">{{
                row.diagnostics.map(tr).join(' · ')
              }}</td>
              <td
                ><v-btn
                  v-if="access.edit && row.importable"
                  variant="tonal"
                  size="small"
                  :disabled="busy"
                  @click="choose(row)"
                  >{{ tr('import') }}</v-btn
                ></td
              >
            </tr></tbody
          >
        </v-table>
        <div class="bar"
          ><v-spacer /><v-btn
            :disabled="!stack.length || busy"
            @click="preview(stack.at(-1), -1)"
            >{{ label('prev') }}</v-btn
          ><v-btn
            :disabled="!page.next || busy"
            @click="preview(page.next, 1)"
            >{{ label('next') }}</v-btn
          ></div
        >
      </section>
      <v-dialog
        :model-value="!!selected"
        :persistent="busy"
        max-width="500"
        @update:model-value="selected = null"
      >
        <v-card v-if="selected" class="pa-5" :dir="dir"
          ><h2 class="text-title-large mb-4"
            >{{ tr('import') }} · {{ selected.source.tag }} ·
            {{ selected.condition }}</h2
          >
          <v-textarea
            v-model="reason"
            :label="label('reason')"
            maxlength="2000"
            autofocus
          />
          <v-card-actions
            ><v-btn :disabled="busy" @click="selected = null">{{
              $t('common.cancel')
            }}</v-btn
            ><v-btn
              color="primary"
              :disabled="!reason.trim()"
              :loading="busy"
              @click="save"
              >{{ $t('common.confirm') }}</v-btn
            ></v-card-actions
          >
        </v-card></v-dialog
      >
    </div></main
  >
</template>
<script setup>
  import { ref, inject } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useRoute, useRouter } from 'vue-router'
  import { useIssues } from '../lib/alarmIssues'
  import '../styles/alarmIssues.css'
  const { api, error, fail, label, dir, date } = useIssues('alarmRegister')
  const { t, te } = useI18n()
  const tr = (k) => (te('register.' + k) ? t('register.' + k) : label(k))
  const access = inject('issueAccess')
  const router = useRouter()
  const station = ref(String(useRoute().query.station || ''))
  const scope = ref(''),
    page = ref(null),
    selected = ref(null),
    busy = ref(false),
    reason = ref('')
  const stack = ref([]),
    cursor = ref(0)
  const link = (id) => ({
    path: '/alarm-register/' + id,
    query: { station: scope.value },
  })
  const policy = ref(null),
    policyText = ref(''),
    policyReason = ref(''),
    policyAction = ref('')
  async function morePolicies() {
    busy.value = true
    try {
      const data = await api('policies', {
        group1: scope.value,
        before: policy.value.history.at(-1).version,
      })
      if (data.version !== policy.value.version) throw new Error('CONFLICT')
      policy.value.history.push(...data.history)
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  async function decide() {
    busy.value = true
    error.value = ''
    try {
      await api('policy', {
        group1: scope.value,
        version: policy.value.version,
        reason: policyReason.value,
        policy: policyText.value,
        action: policyAction.value,
      })
      policyAction.value = policyReason.value = policyText.value = ''
      policy.value = await api('policies', { group1: scope.value })
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
    }
  }
  async function preview(after, direction = 0) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    const group1 = direction ? scope.value : station.value.trim()
    try {
      policyAction.value = policyReason.value = policyText.value = ''
      const [rows, records] = await Promise.all([
        api('preview', { group1, after }),
        api('policies', { group1 }),
      ])
      page.value = rows
      policy.value = records
      scope.value = group1
      if (direction === 1) stack.value.push(cursor.value)
      else if (direction === -1) stack.value.pop()
      else stack.value = []
      cursor.value = after
    } catch (e) {
      page.value = null
      fail(e)
    } finally {
      busy.value = false
    }
  }
  function choose(row) {
    selected.value = row
    reason.value = ''
  }
  async function save() {
    busy.value = true
    error.value = ''
    try {
      const { pointKey, condition, token, version } = selected.value
      const saved = await api('import', {
        pointKey,
        condition,
        token,
        version,
        reason: reason.value,
        group1: scope.value,
      })
      await router.push(link(saved.definitionId))
    } catch (e) {
      fail(e)
    } finally {
      busy.value = false
      selected.value = null
    }
  }
  if (station.value) preview(0)
</script>
