<template>
  <main class="issue-workspace" :dir="dir">
    <div class="wrap">
      <header class="bar">
        <h1>{{ label('title') }}</h1><v-spacer />
        <small v-if="page.at"
          >{{ label('updated') }} · {{ date(page.at) }}</small
        >
        <v-btn variant="tonal" :loading="busy" @click="load()">{{
          $t('common.refresh')
        }}</v-btn>
      </header>
      <div class="stats">
        <button
          v-for="v in views"
          :key="v"
          :aria-pressed="filter.view === v"
          @click="load(v)"
        >
          <strong
            :class="v === 'overdue' && page.counts?.overdue ? 'text-error' : ''"
            >{{ page.counts?.[v] ?? '—' }}</strong>{{ label(v) }}
        </button>
      </div>
      <form class="bar filters" @submit.prevent="load()">
        <v-text-field
          v-for="key in ['group1', 'tag', 'ref']"
          :key="key"
          v-model="draft[key]"
          :label="label(key)"
          clearable
          hide-details
          density="compact"
          variant="outlined"
        />
        <v-btn type="submit" color="primary">{{
          $t('alarmsViewer.hist.find')
        }}</v-btn>
      </form>
      <v-alert v-if="error" type="warning">{{ error }}</v-alert>
      <section class="panel" :aria-busy="busy">
        <v-table hover>
          <thead
            ><tr
              ><th
                v-for="k in [
                  'ref',
                  'tag',
                  'status',
                  'owner',
                  'dueAt',
                  'updated',
                ]"
                :key="k"
                >{{ label(k) }}</th
              ></tr
            ></thead
          >
          <tbody>
            <tr v-for="item in page.items" :key="item._id">
              <td
                ><router-link :to="'/alarm-issues/' + item._id"
                  ><strong>{{ item.ref }}</strong></router-link
                ></td
              >
              <td
                ><strong>{{ item.tag }}</strong
                ><br /><small
                  >{{ item.group1 }} · {{ category(item.category) }}</small
                ></td
              >
              <td
                ><v-chip size="small" color="primary">{{
                  label(item.status)
                }}</v-chip></td
              >
              <td>{{ item.ownerName || item.owner || '—' }}</td>
              <td
                :class="
                  (
                    new Date(item.dueAt) < new Date(page.at) &&
                    !['closed', 'linked'].includes(item.status)
                  ) ?
                    'text-error'
                  : ''
                "
                >{{ date(item.dueAt) }}</td
              >
              <td>{{ date(item.updatedAt) }}</td>
            </tr>
          </tbody>
        </v-table>
        <div class="bar">
          <small
            >{{ page.items?.length ?? 0 }} /
            {{ page.counts?.[filter.view] ?? '—' }}</small
          ><v-spacer />
          <v-btn
            :disabled="busy || !stack.length"
            variant="text"
            @click="load(filter.view, -1)"
            >{{ label('prev') }}</v-btn
          >
          <v-btn
            :disabled="busy || !page.next"
            variant="tonal"
            @click="load(filter.view, 1)"
            >{{ label('next') }}</v-btn
          >
        </div>
      </section>
    </div>
  </main>
</template>
<script setup>
  import { ref } from 'vue'
  import { getUserSetting, setUserSetting } from '../lib/viewerHelpers'
  import { useIssues } from '../lib/alarmIssues'
  import '../styles/alarmIssues.css'
  const { api, label, error, date, dir, fail, category } = useIssues()
  const views = ['open', 'unassigned', 'mine', 'overdue', 'verifying', 'all']
  const setting = 'alarm-issue-filters'
  let saved
  try {
    saved = JSON.parse(getUserSetting(setting))
  } catch {
    /* discard invalid settings */
  }
  const filter = ref({
    view: views.includes(saved?.view) ? saved.view : 'open',
    group1: saved?.group1 || '',
    tag: saved?.tag || '',
    ref: saved?.ref || '',
  })
  const draft = ref({ ...filter.value })
  const page = ref({}),
    stack = ref([]),
    busy = ref(false)
  let request
  async function load(view = filter.value.view, direction = 0) {
    request?.abort()
    const current = (request = new AbortController())
    busy.value = true
    error.value = ''
    const cursors =
      direction === 1 ? [...stack.value, page.value.next]
      : direction === -1 ? stack.value.slice(0, -1)
      : []
    const query = direction ? filter.value : { view }
    if (!direction)
      for (const key of ['tag', 'group1', 'ref'])
        if (draft.value[key]?.trim()) query[key] = draft.value[key].trim()
    try {
      const result = await api(
        'list',
        { ...query, limit: 20, cursor: cursors.at(-1) },
        current.signal
      )
      if (current !== request) return
      page.value = result
      filter.value = query
      stack.value = cursors
      setUserSetting(setting, JSON.stringify(query))
    } catch (e) {
      if (current === request) {
        page.value = {}
        fail(e)
      }
    } finally {
      if (current === request) busy.value = false
    }
  }
  load()
</script>
