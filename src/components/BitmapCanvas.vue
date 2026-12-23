<script setup lang="ts">
import { ref, watch } from 'vue';

const props = defineProps<{ bitmap: ImageBitmap | null }>();
const canvas = ref<HTMLCanvasElement | null>(null);

watch([canvas, () => props.bitmap], ([target, bitmap]) => {
  if (!target || !bitmap?.width) return;
  target.width = bitmap.width;
  target.height = bitmap.height;
  target.getContext('bitmaprenderer')?.transferFromImageBitmap(bitmap);
}, { flush: 'post' });
</script>

<template>
  <canvas ref="canvas"></canvas>
</template>
