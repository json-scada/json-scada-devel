<template>
  <v-dialog
    :model-value="true"
    :persistent="busy"
    max-width="520"
    @update:model-value="emit('close')"
  >
    <v-card :dir="dir" class="pa-5" style="overflow: auto">
      <h2 class="text-title-large mb-3">{{ label('report') }}</h2>
      <template v-if="receipt">
        <v-alert type="success"
          >{{ receipt.ref }} · {{ date(receipt.receivedAt) }}</v-alert
        >
        <v-btn
          v-if="access.manage"
          :href="'/#/alarm-issues/' + receipt.issueId"
          target="_blank"
          rel="noopener"
          class="mt-3"
          >{{ label('title') }} ↗</v-btn
        >
      </template>
      <template v-else>
        <v-select
          v-if="selection.grouped"
          v-model="row"
          :items="selection.rows"
          :item-title="
            (r) => date(r.timeTag) + ' · ' + r.displayValue + ' · ' + r._id
          "
          item-value="_id"
          return-object
          :label="label('occurrence')"
          :disabled="busy"
          autofocus
        />
        <template v-if="row">
          <v-sheet
            rounded
            class="pa-3 mb-4"
            color="primary"
            style="overflow-wrap: anywhere"
          >
            <strong>{{ row.station }} · {{ row.tag }}</strong>
            <div>{{ row.text }} · {{ row.displayValue }}</div>
            <div>{{ date(row.timeTag) }} · {{ row._id }}</div>
          </v-sheet>
          <p class="mb-3">{{ label('independent') }}</p>
          <v-select
            v-model="draft.category"
            :disabled="locked"
            :items="
              reportCategories.map((value) => ({
                value,
                title: label(value),
              }))
            "
            :label="label('category')"
          />
          <v-textarea
            v-model="draft.note"
            :disabled="locked"
            maxlength="2000"
            rows="3"
            :label="label('comment')"
          />
          <v-select
            v-if="matches.length"
            v-model="draft.target"
            :disabled="locked"
            :items="matches"
            :item-title="(item) => item.ref + ' · ' + label(item.status)"
            item-value="_id"
            return-object
            clearable
            :label="label('link')"
          />
        </template>
      </template>
      <v-alert v-if="error" type="warning">{{ error }}</v-alert>
      <div class="d-flex flex-wrap justify-end ga-2 mt-4">
        <v-btn :disabled="busy" @click="emit('close')">{{
          $t('common.close')
        }}</v-btn>
        <v-btn
          v-if="row && !receipt"
          color="primary"
          :loading="busy"
          @click="send"
          >{{ draft.pending ? $t('common.refresh') : label('report') }}</v-btn
        >
      </div>
    </v-card>
  </v-dialog>
</template>
<script setup>
  import { computed, inject, ref, watch } from 'vue'
  import { reportCategories, useIssues } from '../lib/alarmIssues'
  const props = defineProps({ selection: { type: Object, required: true } })
  const emit = defineEmits(['close'])
  const access = inject('issueAccess')
  const { label, date, api, fail, error, dir } = useIssues()
  const row = ref(props.selection.grouped ? null : props.selection.rows[0])
  const matches = ref([]),
    busy = ref(false),
    receipt = ref(null),
    draft = ref({})
  const locked = computed(() => busy.value || !!draft.value.pending)
  const key = computed(
    () => 'issue-draft:' + access.value.key + ':' + row.value?._id
  )
  function save() {
    try {
      if (
        !draft.value.pending &&
        !draft.value.note &&
        !draft.value.target &&
        draft.value.category === 'repeat'
      ) {
        sessionStorage.removeItem(key.value)
        return
      }
      sessionStorage.setItem(
        key.value,
        JSON.stringify({ ...draft.value, source: row.value })
      )
    } catch {
      /* Keep the mounted draft usable. */
    }
  }
  watch(draft, save, { deep: true, flush: 'sync' })
  watch(
    row,
    async (r, _, cleanup) => {
      const controller = new AbortController()
      cleanup(() => controller.abort())
      matches.value = []
      error.value = ''
      if (!r) return
      let saved
      try {
        saved = JSON.parse(sessionStorage.getItem(key.value))
      } catch {
        /* empty */
      }
      draft.value = saved || { category: 'repeat', note: '', target: null }
      if (access.value.manage)
        try {
          const result = await api(
            'list',
            { group1: r.station, tag: r.tag, openOnly: true, limit: 10 },
            controller.signal
          )
          matches.value = result.items.map(({ _id, ref, status, version }) => ({
            _id,
            ref,
            status,
            version,
          }))
          if (!draft.value.pending)
            draft.value.target =
              matches.value.find((x) => x._id === draft.value.target?._id) ||
              null
        } catch (e) {
          fail(e)
        }
    },
    { immediate: true }
  )
  async function send() {
    if (busy.value) return
    busy.value = true
    error.value = ''
    const d = draft.value
    try {
      if (d.pending) {
        try {
          receipt.value = await api('receipt', {
            submissionKey: d.pending.submissionKey,
          })
        } catch (e) {
          if (e.message !== 'NOT_FOUND') throw e
        }
      } else {
        const end = Date.parse(row.value.timeTag) + 1
        d.pending = {
          occurrenceId: row.value._id,
          category: d.category,
          note: d.note.trim(),
          submissionKey: Array.from(
            crypto.getRandomValues(new Uint32Array(4))
          ).join('-'),
          begin: new Date(end - 86400000).toISOString(),
          end: new Date(end).toISOString(),
          ...(d.target ?
            { issueId: d.target._id, version: d.target.version }
          : {}),
        }
      }
      receipt.value ||= await api('report', d.pending)
      try {
        sessionStorage.removeItem(key.value)
      } catch {
        /* storage disabled */
      }
    } catch (e) {
      if (
        [
          'CONFLICT',
          'INVALID_INPUT',
          'ACTION_NOT_ALLOWED',
          'NOT_FOUND',
        ].includes(e.message)
      ) {
        d.pending = null
        d.target = null
        matches.value = []
      }
      fail(e)
    } finally {
      busy.value = false
    }
  }
</script>
