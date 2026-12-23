<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { Download, Image as ImageIcon, Loader2, Pencil, Plus, Trash2, Upload, X } from 'lucide-vue-next';
import { isCancelled, saveFile } from '../services/fileSaver';
import { PROJECT_EXTENSION } from '../services/projectFile';
import { useAppStore } from '../stores/appStore';

const emit = defineEmits<{ close: [] }>();
const store = useAppStore();
const dialog = ref<HTMLDialogElement | null>(null);
const nameInput = ref<HTMLInputElement[]>([]);
const editingId = ref<string | null>(null);
const draftName = ref('');
const deletingId = ref<string | null>(null);
const importInput = ref<HTMLInputElement | null>(null);
// The project being exported, or 'import'.
const busy = ref<string | null>(null);
const message = ref<{ text: string; isError: boolean } | null>(null);

const projects = computed(() => store.workspaces.map(ws => {
  const cover = ws.nodes.find(node => node.id === ws.activeNodeId) ?? ws.nodes[ws.nodes.length - 1];
  return {
    id: ws.id,
    name: ws.name,
    count: ws.nodes.length,
    lastUsed: ws.nodes.reduce((latest, node) => Math.max(latest, node.createdAt), ws.createdAt),
    thumbnail: cover?.finalResultThumbnailBase64,
  };
}).sort((a, b) => b.lastUsed - a.lastUsed));

onMounted(() => {
  dialog.value?.showModal();
  for (const ws of store.workspaces) void store.fillThumbnails(ws);
});

function formatDate(timestamp: number) {
  return new Date(timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function close() {
  dialog.value?.close();
}

function openProject(id: string) {
  store.setActiveWorkspace(id);
  close();
}

async function exportProject(id: string, name: string) {
  busy.value = id;
  message.value = null;
  try {
    const { file, missing } = await store.exportWorkspace(id);
    const path = await saveFile(`${name}.${PROJECT_EXTENSION}`, file);
    message.value = { text: `Saved to ${path}${missing ? `. ${missing} missing images were left out.` : ''}`, isError: missing > 0 };
  } catch (error) {
    if (!isCancelled(error)) message.value = { text: error instanceof Error ? error.message : 'Export failed.', isError: true };
  } finally {
    busy.value = null;
  }
}

async function importProject(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  busy.value = 'import';
  message.value = null;
  try {
    await store.importWorkspace(file);
    close();
  } catch (error) {
    message.value = { text: error instanceof Error ? error.message : 'Import failed.', isError: true };
  } finally {
    busy.value = null;
  }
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
        <button type="button" :disabled="!!busy" title="Open a project file" @click="importInput?.click()"
          class="ml-auto flex items-center gap-2 rounded-lg border border-border px-3.5 py-2 text-sm font-medium transition-colors hover:bg-surface-hover disabled:opacity-50">
          <Loader2 v-if="busy === 'import'" :size="16" class="animate-spin" />
          <Upload v-else :size="16" /> Import
        </button>
        <input ref="importInput" type="file" class="hidden" :accept="`.${PROJECT_EXTENSION}`" @change="importProject" />
        <button type="button" @click="createProject"
          class="flex items-center gap-2 rounded-lg bg-primary px-3.5 py-2 text-sm font-bold text-[#000] transition-colors hover:bg-primary-hover">
          <Plus :size="16" /> New project
        </button>
        <button type="button" aria-label="Close" title="Close (Esc)" @click="close"
          class="rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-hover hover:text-text-main">
          <X :size="18" />
        </button>
      </header>

      <p v-if="message" role="status" class="shrink-0 break-all border-b px-6 py-2.5 text-xs"
        :class="message.isError ? 'border-red-500/40 bg-red-500/10 text-red-200' : 'border-green-500/30 bg-green-500/10 text-green-200'">
        {{ message.text }}
      </p>

      <ul class="grid flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4 overflow-y-auto p-6">
        <li v-for="project in projects" :key="project.id" :data-project-id="project.id"
          class="relative overflow-hidden rounded-xl border bg-background transition-colors"
          :class="project.id === store.activeWorkspaceId ? 'border-primary' : 'border-border hover:border-text-muted/60'">
          <button type="button" :aria-label="`Open ${project.name}`"
            :autofocus="project.id === store.activeWorkspaceId" @click="openProject(project.id)"
            class="relative flex aspect-[3/2] w-full items-center justify-center bg-black/40 -outline-offset-2 focus-visible:outline-2 focus-visible:outline-primary">
            <img v-if="project.thumbnail" :src="project.thumbnail" alt="" draggable="false" class="size-full object-contain" />
            <ImageIcon v-else :size="28" class="text-text-muted/40" />
          </button>

          <div class="flex items-center gap-1 border-t border-border py-2.5 pl-3 pr-1.5">
            <div class="min-w-0 flex-1">
              <input v-if="editingId === project.id" ref="nameInput" v-model="draftName" aria-label="Project name"
                @keydown.enter.prevent="commitRename" @keydown.esc.prevent.stop="editingId = null" @blur="commitRename"
                class="-ml-1.5 block h-5 w-[calc(100%+0.375rem)] select-text rounded bg-surface px-1.5 text-sm font-medium outline outline-primary" />
              <p v-else class="truncate text-sm font-medium" :title="project.name">{{ project.name }}</p>
              <p class="mt-0.5 text-xs text-text-muted">
                {{ project.count }} {{ project.count === 1 ? 'image' : 'images' }} · {{ formatDate(project.lastUsed) }}
              </p>
            </div>
            <button type="button" :aria-label="`Rename ${project.name}`" title="Rename"
              @click="startRename(project.id, project.name)"
              class="rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-hover hover:text-text-main">
              <Pencil :size="14" />
            </button>
            <button type="button" :aria-label="`Export ${project.name}`" title="Export to a file" :disabled="!!busy"
              @click="exportProject(project.id, project.name)"
              class="rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-hover hover:text-text-main disabled:opacity-50">
              <Loader2 v-if="busy === project.id" :size="14" class="animate-spin" />
              <Download v-else :size="14" />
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
