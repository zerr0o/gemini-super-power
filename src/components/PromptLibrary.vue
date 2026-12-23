<script setup lang="ts">
import { computed, ref } from 'vue';
import { History, Star } from 'lucide-vue-next';
import { useAppStore } from '../stores/appStore';

const FAVORITES_KEY = 'favorite_prompts';
const SHOWN = 100;

const emit = defineEmits<{ pick: [prompt: string] }>();
const store = useAppStore();
const anchor = ref<HTMLElement | null>(null);
const menu = ref<HTMLElement | null>(null);
const search = ref('');
const favorites = ref<string[]>(readFavorites());

function readFavorites(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter(entry => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

// The history is already in the projects: every generated image keeps its prompt.
const prompts = computed(() => {
  const lastUse = new Map<string, number>(favorites.value.map(prompt => [prompt, 0]));
  for (const { nodes } of store.workspaces) {
    for (const { model, isUpscale, prompt, createdAt } of nodes) {
      const text = prompt.trim();
      if (text && model !== 'Local' && !isUpscale) lastUse.set(text, Math.max(createdAt, lastUse.get(text) ?? 0));
    }
  }
  const wanted = search.value.trim().toLowerCase();
  return [...lastUse]
    .map(([text, usedAt]) => ({ text, usedAt, isFavorite: favorites.value.includes(text) }))
    .filter(({ text }) => text.toLowerCase().includes(wanted))
    .sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || b.usedAt - a.usedAt)
    .slice(0, SHOWN);
});

function toggleFavorite(text: string) {
  favorites.value = favorites.value.includes(text)
    ? favorites.value.filter(entry => entry !== text)
    : [text, ...favorites.value];
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites.value));
}

function place(event: Event) {
  const box = anchor.value?.getBoundingClientRect();
  if ((event as ToggleEvent).newState !== 'open' || !box || !menu.value) return;
  search.value = '';
  menu.value.style.right = `${innerWidth - box.right}px`;
  menu.value.style.bottom = `${innerHeight - box.top + 8}px`;
}

function pick(text: string) {
  menu.value?.hidePopover();
  emit('pick', text);
}
</script>

<template>
  <div ref="anchor">
    <button popovertarget="prompt-library" title="Reuse a prompt from any project"
      class="flex items-center gap-1 rounded border border-border bg-background px-2 py-1 text-xs transition-colors hover:border-primary/50 hover:text-primary">
      <History :size="12" /> History
    </button>
    <div id="prompt-library" ref="menu" popover aria-label="Prompt history" @beforetoggle="place"
      class="inset-auto w-[400px] overflow-hidden rounded-xl border border-border bg-surface p-0 text-text-main shadow-xl">
      <div class="flex max-h-[min(560px,70vh)] flex-col">
        <input v-model="search" type="search" autofocus aria-label="Search prompts" placeholder="Search prompts"
          class="shrink-0 border-b border-border bg-transparent px-4 py-3 text-sm focus:outline-none" />
        <ul v-if="prompts.length" class="min-h-0 flex-1 overflow-y-auto p-1.5">
          <li v-for="{ text, isFavorite } in prompts" :key="text" class="group flex items-start rounded-lg hover:bg-surface-hover">
            <button class="min-w-0 flex-1 px-2.5 py-2 text-left" :title="text" @click="pick(text)">
              <span class="line-clamp-3 break-words text-xs leading-relaxed">{{ text }}</span>
            </button>
            <button :aria-label="isFavorite ? 'Remove from favorites' : 'Add to favorites'" :aria-pressed="isFavorite"
              class="p-2 transition-colors hover:text-primary" :class="isFavorite ? 'text-primary' : 'text-text-muted/50 group-hover:text-text-muted'"
              @click="toggleFavorite(text)">
              <Star :size="14" :class="{ 'fill-current': isFavorite }" />
            </button>
          </li>
        </ul>
        <p v-else class="p-6 text-center text-xs text-text-muted">
          {{ search ? 'No prompt matches this search.' : 'The prompts you generate with will be listed here.' }}
        </p>
      </div>
    </div>
  </div>
</template>
