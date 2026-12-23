<script setup lang="ts">
import { ref, watch } from 'vue';
import { scaledImage } from '../services/scaledImages';

// Shows a small copy of an original. An 8K data URL bound to an <img> freezes the window while it loads.
const props = defineProps<{ source?: string | null; trackKey: string; placeholder?: string | null }>();
const url = ref('');

watch(() => [props.source, props.trackKey] as const, async ([source, trackKey], _, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  url.value = '';
  if (!source) return;
  const scaled = await scaledImage(source, trackKey).catch(() => source);
  if (!stale) url.value = scaled;
}, { immediate: true });
</script>

<template>
  <img :src="url || placeholder || undefined" />
</template>
