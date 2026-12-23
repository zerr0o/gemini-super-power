<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { Image as ImageIcon, Loader2, Pencil, Plus, Trash2, X } from 'lucide-vue-next';
import { useAppStore } from '../stores/appStore';
import { resolveBlobSafe } from '../services/blobStore';

const emit = defineEmits<{ close: [] }>();
const store = useAppStore();
const dialog = ref<HTMLDialogElement | null>(null);
const nameInput = ref<HTMLInputElement[]>([]);
const editingId = ref<string | null>(null);
const draftName = ref('');
const deletingId = ref<string | null>(null);
const openingId = ref<string | null>(null);
const failedId = ref<string | null>(null);
// Small images have no separate thumbnail: their original is stored alone.
const originals = ref<Record<string, string>>({});

const projects = computed(() => store.workspaces.map(ws => {
  const cover = ws.nodes.find(node => node.id === ws.activeNodeId) ?? ws.nodes[ws.nodes.length - 1];
  return {
    id: ws.id,
    name: ws.name,
    count: ws.nodes.length,
    lastUsed: ws.nodes.reduce((latest, node) => Math.max(latest, node.createdAt), ws.createdAt),
    cover,
    thumbnail: cover ? cover.finalResultThumbnailBase64 || originals.value[cover.id] : '',
  };
}).sort((a, b) => b.lastUsed - a.lastUsed));

onMounted(async () => {
  dialog.value?.showModal();
  for (const { cover, thumbnail } of projects.value) {
    if (cover && !thumbnail) originals.value[cover.id] = await resolveBlobSafe(cover.finalResultBase64 ?? cover.blobBase64);
  }
});

function formatDate(timestamp: number) {
  return new Date(timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function close() {
  dialog.value?.close();
}

async function openProject(id: string) {
  if (openingId.value) return;
  failedId.value = null;
  openingId.value = id;
  if (id !== store.activeWorkspaceId) await store.setActiveWorkspace(id);
  openingId.value = null;
  if (store.activeWorkspaceId === id) close();
  else failedId.value = id;
}

function createProject() {
  store.createWorkspace(`New Session ${store.workspaces.length + 1}`);
  close();
}

async function startRename(id: string, name: string) {
  deletingId.value = null;
  editingId.value = id;
  draftName.value = name;
  await nextTick();
  nameInput.value[0]?.select();
}

// Also runs on blur, after Enter or Escape already ended the edit.
function commitRename() {
  const name = draftName.value.trim();
  if (editingId.value && name) store.renameWorkspace(editingId.value, name);
  editingId.value = null;
}

function deleteProject(id: string) {
  deletingId.value = null;
  store.deleteWorkspace(id);
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="projects-title"
    class="m-auto h-[min(760px,calc(100vh-4rem))] w-[min(1080px,calc(100vw-4rem))] max-h-none max-w-none overflow-hidden rounded-2xl border border-border bg-surface p-0 text-text-main shadow-[0_20px_80px_rgba(0,0,0,0.8)] backdrop:bg-black/70 app-region-no-drag"
    @close="emit('close')" @mousedown.self="close">
    <div class="flex h-full flex-col">
      <header class="flex shrink-0 items-center gap-3 border-b border-border px-6 py-4">
        <h2 id="projects-title" class="text-lg font-bold">Projects</h2>
        <span class="text-sm tabular-nums text-text-muted">{{ projects.length }}</span>
        <button type="button" @click="createProject"
          class="ml-auto flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-bold text-[#000] transition-colors hover:bg-primary-hover">
          <Plus :size="16" /> New project
        </button>
        <button type="button" aria-label="Close" title="Close (Esc)" @click="close"
          class="rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-hover hover:text-text-main">
          <X :size="18" />
        </button>
      </header>

      <ul class="grid flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4 overflow-y-auto p-6">
        <li v-for="project in projects" :key="project.id" :data-project-id="project.id"
          class="relative overflow-hidden rounded-xl border bg-background transition-colors"
          :class="project.id === store.activeWorkspaceId ? 'border-primary' : 'border-border hover:border-text-muted/60'">
          <button type="button" :aria-label="`Open ${project.name}`" :disabled="!!openingId"
            :autofocus="project.id === store.activeWorkspaceId" @click="openProject(project.id)"
            class="relative flex aspect-[3/2] w-full items-center justify-center bg-black/40 -outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary">
            <img v-if="project.thumbnail" :src="project.thumbnail" alt="" draggable="false" class="size-full object-contain" />
            <ImageIcon v-else :size="28" class="text-text-muted/40" />
            <span v-if="openingId === project.id" class="absolute inset-0 flex items-center justify-center bg-black/60">
              <Loader2 :size="26" class="animate-spin text-primary" />
            </span>
          </button>

          <div class="flex items-center gap-1 border-t border-border py-2.5 pl-3 pr-1.5">
            <div class="min-w-0 flex-1">
              <input v-if="editingId === project.id" ref="nameInput" v-model="draftName" aria-label="Project name"
                @keydown.enter.prevent="commitRename" @keydown.esc.prevent.stop="editingId = null" @blur="commitRename"
                class="-ml-1.5 block h-5 w-[calc(100%+0.375rem)] select-text rounded bg-surface px-1.5 text-sm font-medium outline outline-primary" />
              <p v-else class="truncate text-sm font-medium" :title="project.name">{{ project.name }}</p>
              <p v-if="failedId === project.id" class="mt-0.5 text-xs text-red-400">This project could not be opened.</p>
              <p v-else class="mt-0.5 text-xs text-text-muted">
                {{ project.count }} {{ project.count === 1 ? 'image' : 'images' }} · {{ formatDate(project.lastUsed) }}
              </p>
            </div>
            <button type="button" :aria-label="`Rename ${project.name}`" title="Rename"
              @click="startRename(project.id, project.name)"
              class="rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-hover hover:text-text-main">
              <Pencil :size="14" />
            </button>
            <button type="button" :aria-label="`Delete ${project.name}`" title="Delete" @click="deletingId = project.id"
              class="rounded-lg p-2 text-text-muted transition-colors hover:bg-red-500/15 hover:text-red-400">
              <Trash2 :size="14" />
            </button>
          </div>

          <div v-if="deletingId === project.id"
            class="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/90 p-4 text-center">
            <p class="text-sm">
              Delete <strong class="break-words">{{ project.name }}</strong> and all its images?
              <span class="mt-1 block text-xs text-text-muted">This cannot be undone.</span>
            </p>
            <div class="flex gap-2">
              <button type="button" @click="deletingId = null"
                class="rounded-lg border border-border px-3.5 py-2 text-sm transition-colors hover:bg-surface-hover">Cancel</button>
              <button type="button" @click="deleteProject(project.id)"
                class="rounded-lg bg-red-500 px-3.5 py-2 text-sm font-bold text-white transition-colors hover:bg-red-600">Delete</button>
            </div>
          </div>
        </li>
      </ul>
    </div>
  </dialog>
</template>
