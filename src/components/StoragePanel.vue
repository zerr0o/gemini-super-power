<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { Loader2 } from 'lucide-vue-next';
import { useAppStore } from '../stores/appStore';
import { planCleanup, type CleanupPlan } from '../services/storageCleanup';

const WORTH_IT = 100_000;
const store = useAppStore();
const plan = ref<CleanupPlan | null>(null);
const error = ref('');
const freed = ref(0);

onMounted(measure);

async function measure() {
  plan.value = null;
  try {
    plan.value = await planCleanup(store.workspaces);
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : 'Unable to read the storage.';
  }
}

function clean() {
  if (!plan.value) return;
  store.cleanStorage(plan.value);
  freed.value = plan.value.spare;
  void measure();
}

function formatSize(bytes: number) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
}
</script>

<template>
  <section class="flex flex-col gap-2">
    <h3 class="text-xs font-semibold uppercase tracking-wider text-text-muted">Storage</h3>
    <div class="flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-sm">
    <div class="flex items-center justify-between gap-4">
      <span class="font-semibold">All projects</span>
      <span v-if="plan" class="tabular-nums text-text-muted">{{ formatSize(plan.used) }} used</span>
      <Loader2 v-else-if="!error" :size="14" class="animate-spin text-text-muted" />
    </div>
    <p v-if="error" class="text-xs text-red-300">{{ error }}</p>
    <p v-else-if="freed" class="text-xs leading-relaxed text-green-300">
      {{ formatSize(freed) }} will be released the next time the app starts.
    </p>
    <template v-else-if="plan">
      <p class="text-xs leading-relaxed text-text-muted">
        <template v-if="plan.spare > WORTH_IT">
          {{ formatSize(plan.spare) }} are duplicates, or full copies that earlier versions kept for each replaced zone.
          The app draws the same images from their layers, so no version, mask or prompt is removed.
        </template>
        <template v-else>Nothing to clean: every stored image is used.</template>
      </p>
      <button v-if="plan.spare > WORTH_IT" @click="clean"
        class="self-start rounded-lg border border-primary/60 px-3.5 py-2 text-xs font-bold text-primary transition-colors hover:bg-primary hover:text-[#000]">
        Free {{ formatSize(plan.spare) }}
      </button>
    </template>
    </div>
  </section>
</template>
