<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { Eye, EyeOff, Layers, RotateCcw } from 'lucide-vue-next';
import { useAppStore } from '../stores/appStore';
import type { BranchLayerStack } from '../services/layerExport';
import ScaledImage from './ScaledImage.vue';
import { canvasToDataUrl, createMaskCanvas, drawDisplayAlpha, loadDisplayBitmap, mergeRegions, type MaskRegion } from '../services/layerRendering';

const props = defineProps<{
  stack: BranchLayerStack | null;
  activeNodeId: string | null;
}>();

const DISPLAY_MAX_SIDE = 2048;
const store = useAppStore();

const layerListRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLCanvasElement | null>(null);
const renderSurfaceRef = ref<HTMLDivElement | null>(null);
const selectedLayerNodeId = ref<string | null>(null);
const brushMode = ref<'hide' | 'reveal'>('hide');
const brushRadius = ref(56);
const brushHardness = ref(0.72);
const isMaskViewEnabled = ref(false);
const isPainting = ref(false);
const hasDirtyMask = ref(false);
const maskCanvas = ref<HTMLCanvasElement | null>(null);
const layerImage = shallowRef<ImageBitmap | null>(null);
const pointerPreview = ref<{ x: number; y: number; inside: boolean } | null>(null);
const containerSize = ref({ width: 0, height: 0 });
const loadError = ref('');

let resizeObserver: ResizeObserver | null = null;
let lastBrushPoint: { x: number; y: number } | null = null;
let renderFrame: number | null = null;
let cachedAlphaMask: HTMLCanvasElement | null = null;
let dirtyRegion: MaskRegion | null = null;

const selectedLayer = computed(() =>
  props.stack?.layers.find(layer => layer.nodeId === selectedLayerNodeId.value) || props.stack?.layers[props.stack.layers.length - 1] || null
);

const selectedLayerIndex = computed(() =>
  props.stack?.layers.findIndex(layer => layer.nodeId === selectedLayerNodeId.value) ?? -1
);

const selectedNode = computed(() =>
  store.nodes.find(node => node.id === selectedLayer.value?.nodeId) || null
);

const selectedLayerHasMask = computed(() => !!selectedNode.value?.layerMask?.dataUrl);

const canvasMetrics = computed(() => {
  const layer = selectedLayer.value;
  if (!layer || containerSize.value.width < 1 || containerSize.value.height < 1) {
    return null;
  }

  const scale = Math.min(
    containerSize.value.width / Math.max(1, layer.width),
    containerSize.value.height / Math.max(1, layer.height),
  );
  const drawWidth = Math.max(1, Math.round(layer.width * scale));
  const drawHeight = Math.max(1, Math.round(layer.height * scale));

  return {
    scale,
    drawWidth,
    drawHeight,
    offsetX: Math.round((containerSize.value.width - drawWidth) / 2),
    offsetY: Math.round((containerSize.value.height - drawHeight) / 2),
  };
});

function rangeFillStyle(value: number, min: number, max: number): Record<string, string> {
  const ratio = (value - min) / Math.max(1e-6, max - min);
  return { '--range-fill': `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%` };
}

function isTypingTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || !!el.closest('input, textarea, select, [contenteditable="true"]');
}

function ensureSelectedLayer() {
  const stack = props.stack;
  if (!stack || stack.layers.length === 0) {
    selectedLayerNodeId.value = null;
    return;
  }

  if (selectedLayerNodeId.value && stack.layers.some(layer => layer.nodeId === selectedLayerNodeId.value)) {
    return;
  }

  selectedLayerNodeId.value = stack.layers.find(layer => layer.nodeId === props.activeNodeId)?.nodeId || stack.layers[stack.layers.length - 1].nodeId;
}

function updateContainerSize() {
  if (!renderSurfaceRef.value) return;
  const rect = renderSurfaceRef.value.getBoundingClientRect();
  containerSize.value = {
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  };
}

function scheduleRender() {
  if (renderFrame !== null) return;

  renderFrame = requestAnimationFrame(async () => {
    renderFrame = null;
    await renderEditor();
  });
}

async function loadSelectedLayerAssets() {
  const layer = selectedLayer.value;
  if (!layer) {
    maskCanvas.value = null;
    layerImage.value = null;
    loadError.value = '';
    scheduleRender();
    return;
  }

  loadError.value = '';

  try {
    const scale = Math.min(1, DISPLAY_MAX_SIDE / Math.max(layer.width, layer.height));
    const image = await loadDisplayBitmap(layer.sourceDataUrl, Math.max(1, Math.round(layer.width * scale)), Math.max(1, Math.round(layer.height * scale)));
    if (layer !== selectedLayer.value) return;
    layerImage.value = image;
    const nodeMask = selectedNode.value?.layerMask ?? layer.layerMask ?? null;
    maskCanvas.value = await createMaskCanvas(nodeMask, layer.width, layer.height);
    cachedAlphaMask = null;
    dirtyRegion = null;
    hasDirtyMask.value = false;
  } catch (error) {
    layerImage.value = null;
    maskCanvas.value = null;
    loadError.value = error instanceof Error ? error.message : 'Unable to load this layer preview.';
  }

  scheduleRender();
}

function drawCheckerboard(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
  const tile = 18;
  ctx.save();
  ctx.fillStyle = '#1A1A1A';
  ctx.fillRect(x, y, width, height);
  ctx.fillStyle = 'rgba(255,255,255,0.06)';

  for (let row = 0; row < Math.ceil(height / tile); row += 1) {
    for (let col = 0; col < Math.ceil(width / tile); col += 1) {
      if ((row + col) % 2 === 0) {
        ctx.fillRect(x + (col * tile), y + (row * tile), tile, tile);
      }
    }
  }

  ctx.restore();
}

function drawCursor(ctx: CanvasRenderingContext2D, metrics: NonNullable<typeof canvasMetrics.value>) {
  if (!pointerPreview.value?.inside || !selectedLayer.value || !maskCanvas.value) return;

  const radiusScale = selectedLayer.value.width / Math.max(1, maskCanvas.value.width);
  const cursorRadius = brushRadius.value * radiusScale * metrics.scale;
  ctx.save();
  ctx.beginPath();
  ctx.arc(pointerPreview.value.x, pointerPreview.value.y, cursorRadius, 0, Math.PI * 2);
  ctx.strokeStyle = brushMode.value === 'hide' ? 'rgba(255, 110, 110, 0.95)' : 'rgba(255, 255, 255, 0.92)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 4]);
  ctx.stroke();
  ctx.restore();
}

async function renderEditor() {
  const canvas = canvasRef.value;
  const layer = selectedLayer.value;
  const metrics = canvasMetrics.value;
  if (!canvas || !layer || !metrics || !maskCanvas.value || !layerImage.value) return;

  if (canvas.width !== containerSize.value.width || canvas.height !== containerSize.value.height) {
    canvas.width = containerSize.value.width;
    canvas.height = containerSize.value.height;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawCheckerboard(ctx, metrics.offsetX, metrics.offsetY, metrics.drawWidth, metrics.drawHeight);

  if (isMaskViewEnabled.value) {
    ctx.drawImage(maskCanvas.value, metrics.offsetX, metrics.offsetY, metrics.drawWidth, metrics.drawHeight);
  } else {
    const { drawWidth, drawHeight } = metrics;
    if (dirtyRegion || cachedAlphaMask?.width !== drawWidth || cachedAlphaMask.height !== drawHeight) {
      cachedAlphaMask = drawDisplayAlpha(maskCanvas.value, drawWidth, drawHeight, cachedAlphaMask, dirtyRegion);
      dirtyRegion = null;
    }
    ctx.drawImage(layerImage.value, metrics.offsetX, metrics.offsetY, metrics.drawWidth, metrics.drawHeight);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(cachedAlphaMask, metrics.offsetX, metrics.offsetY, metrics.drawWidth, metrics.drawHeight);
    ctx.globalCompositeOperation = 'source-over';
  }

  ctx.strokeStyle = selectedLayerHasMask.value ? 'rgba(250, 204, 21, 0.72)' : 'rgba(255,255,255,0.15)';
  ctx.lineWidth = 1;
  ctx.strokeRect(metrics.offsetX + 0.5, metrics.offsetY + 0.5, metrics.drawWidth - 1, metrics.drawHeight - 1);

  drawCursor(ctx, metrics);
}

function getLayerPoint(event: PointerEvent) {
  const canvas = canvasRef.value;
  const layer = selectedLayer.value;
  const metrics = canvasMetrics.value;
  const editableMask = maskCanvas.value;
  if (!canvas || !layer || !metrics || !editableMask) return null;

  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const inside = (
    x >= metrics.offsetX
    && x <= metrics.offsetX + metrics.drawWidth
    && y >= metrics.offsetY
    && y <= metrics.offsetY + metrics.drawHeight
  );

  pointerPreview.value = { x, y, inside };

  if (!inside) return null;

  return {
    x: ((x - metrics.offsetX) / metrics.drawWidth) * editableMask.width,
    y: ((y - metrics.offsetY) / metrics.drawHeight) * editableMask.height,
  };
}

function stampBrush(x: number, y: number) {
  const editableMask = maskCanvas.value;
  if (!editableMask) return;

  const ctx = editableMask.getContext('2d');
  if (!ctx) return;

  const hardness = Math.min(0.99, Math.max(0, brushHardness.value));
  const innerRadius = brushRadius.value * hardness;
  const gradient = ctx.createRadialGradient(x, y, innerRadius, x, y, brushRadius.value);

  if (brushMode.value === 'hide') {
    gradient.addColorStop(0, 'rgb(0, 0, 0)');
    gradient.addColorStop(1, 'rgb(255, 255, 255)');
  } else {
    gradient.addColorStop(0, 'rgb(255, 255, 255)');
    gradient.addColorStop(1, 'rgb(0, 0, 0)');
  }

  ctx.save();
  ctx.globalCompositeOperation = brushMode.value === 'hide' ? 'darken' : 'lighten';
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, brushRadius.value, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  dirtyRegion = mergeRegions(dirtyRegion, { x: x - brushRadius.value, y: y - brushRadius.value, w: brushRadius.value * 2, h: brushRadius.value * 2 });
}

function paintBetweenPoints(from: { x: number; y: number }, to: { x: number; y: number }) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const spacing = Math.max(1, brushRadius.value * 0.35);
  const steps = Math.max(1, Math.ceil(distance / spacing));

  for (let step = 0; step <= steps; step += 1) {
    const t = steps === 0 ? 0 : step / steps;
    stampBrush(
      from.x + ((to.x - from.x) * t),
      from.y + ((to.y - from.y) * t),
    );
  }
}

async function persistMask() {
  const layer = selectedLayer.value;
  const editableMask = maskCanvas.value;
  if (!layer || !editableMask || !hasDirtyMask.value) return;

  const dataUrl = await canvasToDataUrl(editableMask);
  store.setNodeLayerMask(layer.nodeId, {
    dataUrl,
    width: editableMask.width,
    height: editableMask.height,
    updatedAt: Date.now(),
  });
  hasDirtyMask.value = false;
}

function handlePointerDown(event: PointerEvent) {
  const layerPoint = getLayerPoint(event);
  if (!layerPoint) return;

  isPainting.value = true;
  lastBrushPoint = layerPoint;
  stampBrush(layerPoint.x, layerPoint.y);
  hasDirtyMask.value = true;
  canvasRef.value?.setPointerCapture?.(event.pointerId);
  scheduleRender();
}

function handlePointerMove(event: PointerEvent) {
  const layerPoint = getLayerPoint(event);
  if (!isPainting.value || !layerPoint) {
    scheduleRender();
    return;
  }

  if (!lastBrushPoint) {
    lastBrushPoint = layerPoint;
  }

  paintBetweenPoints(lastBrushPoint, layerPoint);
  lastBrushPoint = layerPoint;
  hasDirtyMask.value = true;
  scheduleRender();
}

async function handlePointerUp(event?: PointerEvent) {
  if (event) {
    pointerPreview.value = pointerPreview.value
      ? { ...pointerPreview.value, inside: false }
      : null;
  }

  if (!isPainting.value) {
    scheduleRender();
    return;
  }

  isPainting.value = false;
  lastBrushPoint = null;
  scheduleRender();
  await persistMask();
}

function handlePointerLeave() {
  pointerPreview.value = null;
  scheduleRender();
}

async function resetMask() {
  const layer = selectedLayer.value;
  if (!layer) return;

  maskCanvas.value = await createMaskCanvas(null, layer.width, layer.height);
  cachedAlphaMask = null;
  dirtyRegion = null;
  store.setNodeLayerMask(layer.nodeId, null);
  hasDirtyMask.value = false;
  scheduleRender();
}

watch(
  () => props.stack,
  () => {
    ensureSelectedLayer();
  },
  { immediate: true },
);

watch(
  () => [
    selectedLayerNodeId.value,
    props.stack?.activeNodeId ?? null,
    props.stack?.layers.map(layer => `${layer.nodeId}:${layer.sourceDataUrl.length}:${layer.layerMask?.updatedAt ?? 0}`).join('|') ?? '',
  ],
  async () => {
    await loadSelectedLayerAssets();
  },
  { immediate: true },
);

watch(
  () => [brushRadius.value, brushHardness.value, isMaskViewEnabled.value],
  () => scheduleRender(),
);

watch(
  () => selectedNode.value?.layerMask?.updatedAt ?? 0,
  async () => {
    if (isPainting.value) return;
    await loadSelectedLayerAssets();
  },
);

function handleWindowKeyDown(e: KeyboardEvent) {
  const key = e.key.toLowerCase();
  if (
    key !== 'x'
    || e.ctrlKey
    || e.metaKey
    || e.altKey
    || e.repeat
    || isTypingTarget(e.target)
  ) {
    return;
  }

  e.preventDefault();
  brushMode.value = brushMode.value === 'hide' ? 'reveal' : 'hide';
}

onMounted(() => {
  resizeObserver = new ResizeObserver(() => {
    updateContainerSize();
    scheduleRender();
  });

  if (renderSurfaceRef.value) {
    resizeObserver.observe(renderSurfaceRef.value);
  }

  updateContainerSize();
  scheduleRender();
  window.addEventListener('keydown', handleWindowKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowKeyDown);
  resizeObserver?.disconnect();
  if (renderFrame !== null) {
    cancelAnimationFrame(renderFrame);
  }
});
</script>

<template>
  <div class="grid grid-cols-1 xl:grid-cols-[248px_1fr] gap-5 min-h-[560px]">
    <aside
      v-if="stack && stack.layers.length > 0"
      class="rounded-2xl border border-border bg-surface/60 backdrop-blur-sm p-3 flex flex-col gap-3 self-start max-h-[calc(100vh-17rem)]">
      <div class="flex items-center justify-between px-1 pt-1">
        <span class="text-[10px] uppercase tracking-[0.18em] text-textMuted">Layers</span>
        <span class="text-[10px] text-textMuted/70 tabular-nums">{{ stack.layers.length }}</span>
      </div>

      <div ref="layerListRef" class="flex flex-col gap-2 overflow-y-auto pr-0.5 -mr-0.5">
        <button
          v-for="(layer, index) in stack.layers"
          :key="layer.nodeId"
          class="relative group rounded-xl border text-left p-2 transition-colors flex items-center gap-3"
          :class="selectedLayerNodeId === layer.nodeId
            ? 'border-primary bg-primary/10 shadow-[0_0_18px_rgba(250,204,21,0.12)]'
            : 'border-border bg-background/40 hover:border-primary/50 hover:bg-surfaceHover/40'"
          @click="selectedLayerNodeId = layer.nodeId">
          <span
            class="absolute -top-1.5 -left-1.5 w-4 h-4 rounded-full bg-background border border-border text-[9px] leading-none flex items-center justify-center text-textMuted"
            :class="selectedLayerNodeId === layer.nodeId ? 'border-primary/60 text-primary' : ''">
            {{ index + 1 }}
          </span>
          <div class="relative shrink-0 w-12 h-12 rounded-lg overflow-hidden border border-border bg-black">
            <ScaledImage :source="layer.sourceDataUrl" class="w-full h-full object-contain" draggable="false" />
            <span
              v-if="store.nodes.find(node => node.id === layer.nodeId)?.layerMask"
              class="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-primary shadow-[0_0_10px_rgba(250,204,21,0.5)]">
            </span>
          </div>
          <div class="min-w-0 flex-1">
            <p
              class="text-[10px] uppercase tracking-[0.16em]"
              :class="selectedLayerNodeId === layer.nodeId ? 'text-primary/90' : 'text-textMuted'">
              {{ layer.kind }}
            </p>
            <p class="mt-1 text-xs leading-snug text-textMain line-clamp-2">
              {{ layer.prompt || (index === 0 ? 'Base Image' : 'Untitled layer') }}
            </p>
          </div>
        </button>
      </div>
    </aside>

    <section
      v-if="stack && stack.layers.length > 0"
      class="rounded-2xl border border-border bg-surface/60 backdrop-blur-sm p-4 flex flex-col gap-4 min-h-0">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div class="inline-flex items-center rounded-xl border border-border bg-background/60 p-1">
          <button
            class="px-3 py-1.5 rounded-lg text-xs transition-colors flex items-center gap-2"
            :class="brushMode === 'hide'
              ? 'bg-primary/10 text-primary'
              : 'text-textMuted hover:text-textMain'"
            :style="brushMode === 'hide' ? 'box-shadow: inset 0 0 0 1px rgba(250,204,21,0.55);' : ''"
            title="Paint hides this layer (black mask)"
            @click="brushMode = 'hide'">
            <span class="w-2.5 h-2.5 rounded-[4px] bg-black border border-white/30"></span>
            Hide
          </button>
          <button
            class="px-3 py-1.5 rounded-lg text-xs transition-colors flex items-center gap-2"
            :class="brushMode === 'reveal'
              ? 'bg-primary/10 text-primary'
              : 'text-textMuted hover:text-textMain'"
            :style="brushMode === 'reveal' ? 'box-shadow: inset 0 0 0 1px rgba(250,204,21,0.55);' : ''"
            title="Paint reveals this layer (white mask)"
            @click="brushMode = 'reveal'">
            <span class="w-2.5 h-2.5 rounded-[4px] bg-white"></span>
            Reveal
          </button>
        </div>
        <kbd class="px-1 py-0.5 rounded bg-background/60 border border-border/50 text-[9px] text-textMuted -ml-1">X</kbd>

        <div class="mx-1 w-px h-5 bg-border"></div>

        <button
          class="px-3 py-1.5 rounded-xl border text-xs transition-colors flex items-center gap-2"
          :class="isMaskViewEnabled
            ? 'border-primary text-primary bg-primary/10'
            : 'border-border text-textMuted hover:text-primary hover:border-primary/50'"
          @click="isMaskViewEnabled = !isMaskViewEnabled">
          <Eye v-if="isMaskViewEnabled" :size="13" />
          <EyeOff v-else :size="13" />
          {{ isMaskViewEnabled ? 'Mask View' : 'Layer View' }}
        </button>

        <button
          class="px-3 py-1.5 rounded-xl border text-xs transition-colors flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
          :class="selectedLayerHasMask || hasDirtyMask
            ? 'border-border text-textMuted hover:text-red-300 hover:border-red-400/50'
            : 'border-border text-textMuted/50'"
          :disabled="!selectedLayerHasMask && !hasDirtyMask"
          @click="resetMask">
          <RotateCcw :size="13" />
          Reset
        </button>

        <div class="ml-auto flex items-center gap-2">
          <span
            v-if="hasDirtyMask"
            class="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
            <span class="w-1.5 h-1.5 rounded-full bg-primary animate-pulse"></span>
            Unsaved
          </span>
          <span
            v-else-if="selectedLayerHasMask"
            class="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[10px] text-emerald-300">
            <span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
            Mask saved
          </span>
          <span
            v-else
            class="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background/60 px-2 py-0.5 text-[10px] text-textMuted/80">
            <span class="w-1.5 h-1.5 rounded-full bg-border"></span>
            No mask yet
          </span>
        </div>
      </div>

      <div class="rounded-xl border border-border bg-background/50 px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-x-6 gap-y-3">
        <div class="flex items-center gap-3 flex-1 min-w-[220px]">
          <span class="w-16 shrink-0 text-[10px] uppercase tracking-[0.16em] text-textMuted">Radius</span>
          <input
            v-model.number="brushRadius"
            type="range" min="4" max="256" step="1"
            class="mask-range flex-1"
            :style="rangeFillStyle(brushRadius, 4, 256)" />
          <span class="w-14 text-right text-xs text-primary tabular-nums">{{ brushRadius }} px</span>
        </div>
        <div class="flex items-center gap-3 flex-1 min-w-[220px]">
          <span class="w-16 shrink-0 text-[10px] uppercase tracking-[0.16em] text-textMuted">Hardness</span>
          <input
            v-model.number="brushHardness"
            type="range" min="0" max="1" step="0.01"
            class="mask-range flex-1"
            :style="rangeFillStyle(brushHardness, 0, 1)" />
          <span class="w-14 text-right text-xs text-primary tabular-nums">{{ Math.round(brushHardness * 100) }}%</span>
        </div>
      </div>

      <div
        ref="renderSurfaceRef"
        class="relative flex-1 min-h-[360px] rounded-2xl border border-border overflow-hidden mask-editor-surface shadow-[inset_0_0_0_1px_rgba(255,255,255,0.03)]">
        <canvas
          v-if="!loadError"
          ref="canvasRef"
          class="absolute inset-0 w-full h-full touch-none select-none"
          @pointerdown.prevent="handlePointerDown"
          @pointermove.prevent="handlePointerMove"
          @pointerup.prevent="handlePointerUp"
          @pointercancel.prevent="handlePointerUp"
          @pointerleave="handlePointerLeave" />
        <div
          v-else
          class="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center px-6 text-sm text-red-200 bg-red-500/10">
          <span class="text-[10px] uppercase tracking-[0.18em] text-red-300/80">Load failed</span>
          {{ loadError }}
        </div>

        <div
          v-if="selectedLayer && !loadError"
          class="absolute top-3 right-3 rounded-lg bg-background/70 backdrop-blur-md border border-border/60 px-2 py-1 text-[10px] text-textMuted tabular-nums pointer-events-none">
          {{ selectedLayer.width }} × {{ selectedLayer.height }}
        </div>

        <div
          v-if="pointerPreview?.inside && !loadError"
          class="absolute bottom-3 left-3 rounded-lg bg-background/70 backdrop-blur-md border border-border/60 px-2 py-1 text-[10px] text-textMuted flex items-center gap-1.5 pointer-events-none">
          <span
            class="w-2 h-2 rounded-full"
            :class="brushMode === 'hide' ? 'bg-black border border-white/40' : 'bg-white'"></span>
          {{ brushMode === 'hide' ? 'Hide' : 'Reveal' }} · {{ brushRadius }} px
        </div>

        <div
          v-if="selectedLayer"
          class="absolute bottom-3 right-3 rounded-lg bg-background/70 backdrop-blur-md border border-border/60 px-2 py-1 text-[10px] text-textMuted pointer-events-none">
          Layer {{ selectedLayerIndex >= 0 ? selectedLayerIndex + 1 : '–' }} / {{ stack.layers.length }}
        </div>
      </div>
    </section>

    <div
      v-else
      class="xl:col-span-2 rounded-2xl border border-dashed border-border bg-surface/40 p-10 flex flex-col items-center justify-center gap-2 text-center">
      <Layers :size="22" class="text-textMuted/60" />
      <p class="text-sm text-textMuted">No layers to mask yet</p>
      <p class="text-xs text-textMuted/70 max-w-sm">
        Generate at least one image in the Generation tab, then come back to paint per-layer hide/reveal masks for exports.
      </p>
    </div>
  </div>
</template>

<style scoped>
.mask-editor-surface {
  background-image:
    linear-gradient(45deg, rgba(255, 255, 255, 0.04) 25%, transparent 25%),
    linear-gradient(-45deg, rgba(255, 255, 255, 0.04) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, rgba(255, 255, 255, 0.04) 75%),
    linear-gradient(-45deg, transparent 75%, rgba(255, 255, 255, 0.04) 75%);
  background-size: 24px 24px;
  background-position: 0 0, 0 12px, 12px -12px, -12px 0;
}

.mask-range {
  -webkit-appearance: none;
  appearance: none;
  height: 4px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    var(--color-primary) var(--range-fill, 50%),
    rgba(255, 255, 255, 0.09) var(--range-fill, 50%)
  );
  outline: none;
  cursor: pointer;
}

.mask-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background: var(--color-primary);
  border: 2px solid var(--color-background);
  box-shadow: 0 0 0 1px rgba(250, 204, 21, 0.35), 0 2px 6px rgba(0, 0, 0, 0.5);
  transition: box-shadow 120ms ease-out;
}

.mask-range:hover::-webkit-slider-thumb,
.mask-range:focus-visible::-webkit-slider-thumb {
  box-shadow: 0 0 0 1px rgba(250, 204, 21, 0.6), 0 0 12px rgba(250, 204, 21, 0.35);
}

.mask-range::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background: var(--color-primary);
  border: 2px solid var(--color-background);
  box-shadow: 0 0 0 1px rgba(250, 204, 21, 0.35), 0 2px 6px rgba(0, 0, 0, 0.5);
}

.mask-range:focus-visible {
  outline: 1px solid rgba(250, 204, 21, 0.5);
  outline-offset: 3px;
}
</style>
