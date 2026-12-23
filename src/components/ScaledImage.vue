<script setup lang="ts">
import { ref, watch } from 'vue';
import { displayUrl } from '../services/scaledImages';

// Shows a small copy of an original. An 8K original bound to an <img> freezes the window while it loads.
const props = defineProps<{ source?: string | null; placeholder?: string | null }>();
const url = ref('');

watch(() => props.source, async (source, _, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  url.value = '';
  const scaled = source ? await displayUrl(source).catch(() => '') : '';
  if (!stale) url.value = scaled;
}, { immediate: true });
</script>

<template>
  <img :src="url || placeholder || undefined" />
</template>
