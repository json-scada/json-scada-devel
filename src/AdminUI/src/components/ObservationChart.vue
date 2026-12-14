<template>
  <div class="mt-2">
    <strong>{{ sample.total }} {{ $t('alarmsViewer.alarms') }}</strong>
    <div
      ><small>{{ date(sample.begin) }} – {{ date(sample.end) }}</small></div
    >
    <div
      class="chart"
      dir="ltr"
      role="img"
      :aria-label="sample.bins.join(', ')"
    >
      <span
        v-for="(n, i) in sample.bins"
        :key="i"
        :title="date(start + i * width) + ' · ' + n"
        :style="{ height: (100 * n) / scale + '%' }"
      ></span>
    </div>
  </div>
</template>
<script setup>
  import { computed } from 'vue'
  const props = defineProps({
    sample: { type: Object, required: true },
    peak: Number,
  })
  const date = (v) => new Date(v).toLocaleString()
  const start = computed(() => Date.parse(props.sample.begin))
  const width = computed(
    () =>
      (Date.parse(props.sample.end) - start.value) / props.sample.bins.length
  )
  const scale = computed(() => props.peak || Math.max(1, ...props.sample.bins))
</script>
