<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { ImageNode } from '../stores/appStore';

export interface BranchStep {
  tiles: ImageNode[];
  selected: ImageNode;
  place: 'before' | 'here' | 'after';
}

// Covers the sidebar while A is held, because nothing there can be used then. The image stays clear.
const props = defineProps<{
  steps: BranchStep[];
  currentId: string | null;
  subImageCounts: Map<string, number>;
  thumbnail: (node: ImageNode) => string;
}>();
const emit = defineEmits<{ preview: [id: string]; open: [] }>();

const list = ref<HTMLElement | null>(null);
const hereIndex = computed(() => props.steps.findIndex(step => step.place === 'here'));
const here = computed(() => props.steps[hereIndex.value]);
const variation = computed(() => here.value && here.value.tiles.length > 1
  ? `Variation ${here.value.tiles.indexOf(here.value.selected) + 1} of ${here.value.tiles.length}` : '');

function describe(node: ImageNode) {
  if (node.model !== 'Local') return node.prompt;
  return node.parentId ? 'Imported image' : 'Original image';
}

let isPointing = false;
// Tiles also move under a still pointer while the keyboard navigates. Only a real move selects one.
function point(event: MouseEvent, id: string) {
  if ((!event.movementX && !event.movementY) || id === here.value?.selected.id) return;
  isPointing = true;
  emit('preview', id);
}

function reveal(block: ScrollLogicalPosition) {
  list.value?.querySelector('[data-here]')?.scrollIntoView({ block, behavior: 'instant' });
}
onMounted(() => reveal('center'));
watch(() => here.value?.selected.id, () => {
  // Scrolling would pull the tile away from the pointer.
  if (!isPointing) reveal('nearest');
  isPointing = false;
}, { flush: 'post' });
</script>

<template>
  <section aria-label="Versions of this image" class="absolute inset-0 z-40 flex flex-col bg-surface">
    <header class="flex h-9 shrink-0 items-center justify-between border-b border-border bg-background/60 px-4 text-xs">
      <strong>Step {{ hereIndex + 1 }} of {{ steps.length }}</strong>
      <span class="text-text-muted">{{ variation }}</span>
    </header>

    <ol ref="list" class="min-h-0 flex-1 overflow-y-auto px-3 pt-3">
      <li v-for="(step, index) in steps" :key="index" :data-here="step.place === 'here' || null"
        class="relative flex scroll-my-24 gap-2.5 pb-3">
        <span v-if="index < steps.length - 1" class="absolute -bottom-3 left-2.5 top-3 w-px"
          :class="step.place === 'before' ? 'bg-primary/60' : 'bg-border'"></span>
        <span class="relative mt-2.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums"
          :class="{
            before: 'bg-surface text-primary ring-1 ring-primary/60',
            here: 'bg-primary text-[#000]',
            after: 'bg-surface text-text-muted ring-1 ring-border',
          }[step.place]">{{ index + 1 }}</span>

        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <button v-for="tile in step.tiles" :key="tile.id" type="button" :data-step-id="tile.id" :aria-label="describe(tile)"
            :aria-current="tile.id === step.selected.id && step.place === 'here' ? 'step' : undefined"
            class="relative h-10 w-[57px] shrink-0 overflow-hidden rounded-md bg-black outline"
            :class="tile.id !== step.selected.id
              ? 'opacity-45 outline-border hover:opacity-100'
              : step.place === 'here'
                ? 'outline-[3px] outline-primary'
                : step.place === 'before' ? 'outline-primary/60' : 'opacity-70 outline-text-muted/50 hover:opacity-100'"
            @mousemove="point($event, tile.id)" @mousedown.prevent @click="emit('open')">
            <img v-if="thumbnail(tile)" :src="thumbnail(tile)" alt="" draggable="false" class="size-full object-cover" />
            <span v-if="tile.id === currentId"
              class="absolute left-0 top-0 rounded-br-md bg-green-400 px-1 text-[9px] font-bold leading-3.5 text-[#000]">Current</span>
            <span data-sub-images title="Images generated below this one"
              class="absolute bottom-0.5 right-0.5 min-w-4 rounded-full bg-black/80 px-1 text-center text-[10px] font-semibold leading-4 tabular-nums"
              :class="subImageCounts.get(tile.id) ? 'text-primary' : 'text-white/60'">{{ subImageCounts.get(tile.id) }}</span>
          </button>
          <p class="line-clamp-2 min-w-24 flex-1 basis-24 break-words pl-0.5 text-xs leading-snug"
            :class="step.place === 'here' ? 'text-text-main' : 'text-text-muted'">{{ describe(step.selected) }}</p>
        </div>
      </li>
    </ol>

    <footer class="branch-keys grid shrink-0 grid-cols-2 gap-x-3 gap-y-2.5 border-t border-border bg-background/50 p-4 text-xs text-text-muted">
      <span><kbd>↑</kbd><kbd>↓</kbd> Steps</span>
      <span><kbd>←</kbd><kbd>→</kbd> Variations</span>
      <span><kbd>Space</kbd> Open this one</span>
      <span>Release <kbd>A</kbd> to go back</span>
    </footer>
  </section>
</template>

<style scoped>
.branch-keys kbd {
  display: inline-block;
  min-width: 1.25rem;
  margin-right: 0.25rem;
  padding: 0 0.3rem;
  border: 1px solid var(--color-border);
  border-radius: 0.25rem;
  background: var(--color-surface-hover);
  color: var(--color-text-main);
  font: 600 0.6875rem/1.125rem inherit;
  font-family: inherit;
  text-align: center;
}
</style>
