import { defineStore } from 'pinia';
import { ref, computed, toRaw } from 'vue';
import type { AspectRatio, Resolution, ThinkingLevel } from '../services/geminiService';
import { get, set } from 'idb-keyval';
import { isBlobRef, storeBlob, resolveBlob, trackExistingRef, collectBlobRefs, discardBlobRefs, releaseUnusedBlobs } from '../services/blobStore';

function createNodeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export type ReferenceImageKind = 'upload' | 'crop' | 'implicit-node';

export interface ReferenceImageAsset {
  id: string;
  dataUrl: string;
  sourceUri: string | null;
  sourceNodeId: string | null;
  kind: ReferenceImageKind;
  /** Zone of the source node replaced by the generation. Only set on a primary crop. */
  crop?: ModificationBox | null;
}

export interface ModificationBox {
  x: number;
  y: number;
  w: number;
  h: number;
  originalWidth: number;
  originalHeight: number;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface LayerMaskPayload {
  dataUrl: string;
  width: number;
  height: number;
  updatedAt: number;
}

/** Choices made for a generation. A null ratio or resolution means Auto. */
export interface GenerationSettings {
  aspectRatio: AspectRatio | null;
  resolution: Resolution | null;
  thinkingLevel: ThinkingLevel;
  searchGrounding: boolean;
}

export interface ImageNode {
  id: string;
  parentId: string | null;
  blobBase64: string;
  prompt: string;
  model: string;
  createdAt: number;
  settings?: GenerationSettings | null;
  sourceUri?: string | null;
  modificationBox?: ModificationBox | null;
  referenceSnapshots?: ReferenceImageAsset[];
  geminiResultBase64?: string | null;
  generatedImageSize?: ImageDimensions | null;
  finalImageSize?: ImageDimensions | null;
  layerMask?: LayerMaskPayload | null;
  finalResultBase64?: string;
  finalResultThumbnailBase64?: string | null;
}

// Keep original bytes available for display and persistence without serializing them in metadata.
const imports = new WeakMap<ImageNode, Blob>();
export function importedBlob(node: ImageNode) {
  return imports.get(toRaw(node));
}

export type ImageNodeInput = Omit<ImageNode, 'id'> & { id?: string };

export interface Workspace {
  id: string;
  name: string;
  createdAt: number;
  nodes: ImageNode[];
  activeNodeId: string | null;
  referenceImages: ReferenceImageAsset[];
}

type ReferenceImageInput = string | (Partial<ReferenceImageAsset> & Pick<ReferenceImageAsset, 'dataUrl'>);
type LayerMaskInput = Partial<LayerMaskPayload> & Pick<LayerMaskPayload, 'dataUrl' | 'width' | 'height'>;

export const useAppStore = defineStore('app', () => {
  const workspaces = ref<Workspace[]>([]);
  const activeWorkspaceId = ref<string | null>(null);
  const isHydrated = ref(false);

  // Settings
  const apiKey = ref(localStorage.getItem('gemini_api_key') || import.meta.env.VITE_GEMINI_API_KEY || '');
  function setApiKey(key: string) {
    apiKey.value = key;
    localStorage.setItem('gemini_api_key', key);
  }

  // Active Workspace Computed Accessors
  const activeWorkspace = computed(() => workspaces.value.find(w => w.id === activeWorkspaceId.value) || null);
  const nodes = computed(() => activeWorkspace.value?.nodes || []);
  const activeNodeId = computed(() => activeWorkspace.value?.activeNodeId || null);
  const referenceImages = computed(() => activeWorkspace.value?.referenceImages || []);

  function createReferenceImageId() {
    return `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function normalizeReferenceImage(reference: ReferenceImageInput): ReferenceImageAsset {
    if (typeof reference === 'string') {
      return {
        id: createReferenceImageId(),
        dataUrl: reference,
        sourceUri: null,
        sourceNodeId: null,
        kind: 'upload',
      };
    }

    return {
      id: reference.id || createReferenceImageId(),
      dataUrl: reference.dataUrl || '',
      sourceUri: reference.sourceUri ?? null,
      sourceNodeId: reference.sourceNodeId ?? null,
      kind: reference.kind ?? 'upload',
      crop: cloneModificationBox(reference.crop),
    };
  }

  function cloneModificationBox(box: ModificationBox | null | undefined): ModificationBox | null {
    if (!box) return null;

    return {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      originalWidth: box.originalWidth,
      originalHeight: box.originalHeight,
    };
  }

  function cloneImageDimensions(dimensions: ImageDimensions | null | undefined): ImageDimensions | null {
    if (!dimensions) return null;

    return {
      width: dimensions.width,
      height: dimensions.height,
    };
  }

  function normalizeLayerMask(mask: LayerMaskInput | LayerMaskPayload | null | undefined): LayerMaskPayload | null {
    if (!mask || !mask.dataUrl) return null;

    return {
      dataUrl: mask.dataUrl,
      width: Math.max(1, Math.round(mask.width || 1)),
      height: Math.max(1, Math.round(mask.height || 1)),
      updatedAt: mask.updatedAt ?? Date.now(),
    };
  }


  function normalizeImageNode(node: ImageNode): ImageNode {
    return {
      ...node,
      sourceUri: node.sourceUri ?? null,
      modificationBox: cloneModificationBox(node.modificationBox),
      referenceSnapshots: (node.referenceSnapshots ?? []).map(reference => normalizeReferenceImage(reference)),
      geminiResultBase64: node.geminiResultBase64 ?? null,
      generatedImageSize: cloneImageDimensions(node.generatedImageSize),
      finalImageSize: cloneImageDimensions(node.finalImageSize),
      layerMask: normalizeLayerMask(node.layerMask),
      finalResultBase64: node.finalResultBase64 ?? node.blobBase64,
      finalResultThumbnailBase64: node.finalResultThumbnailBase64 ?? null,
    };
  }

  function normalizeWorkspace(workspace: Workspace): Workspace {
    const rawReferenceImages = (workspace.referenceImages ?? []) as ReferenceImageInput[];

    return {
      ...workspace,
      // Closed while retrying a first image, the project has no active image. Show the latest one.
      activeNodeId: workspace.activeNodeId ?? workspace.nodes?.[workspace.nodes.length - 1]?.id ?? null,
      nodes: (workspace.nodes ?? []).map(node => normalizeImageNode(node)),
      referenceImages: rawReferenceImages.map(reference => normalizeReferenceImage(reference)),
    };
  }

  function serializeReferenceImage(reference: ReferenceImageAsset): ReferenceImageAsset {
    return {
      id: reference.id,
      dataUrl: reference.kind === 'implicit-node' && reference.sourceNodeId ? '' : reference.dataUrl,
      sourceUri: reference.sourceUri ?? null,
      sourceNodeId: reference.sourceNodeId ?? null,
      kind: reference.kind,
      crop: cloneModificationBox(reference.crop),
    };
  }

  let _saveTimer: ReturnType<typeof setTimeout> | null = null;
  let _saveInFlight = false;
  let _savePending = false;
  const isSaveFailing = ref(false);

  async function serializeImageNodeWithBlobs(node: ImageNode): Promise<ImageNode> {
    const nodeId = node.id;
    const blobBase64 = await storeBlob(`${nodeId}:blob`, importedBlob(node) ?? node.blobBase64);

    const geminiResultBase64 = node.geminiResultBase64
      ? await storeBlob(`${nodeId}:gemini`, node.geminiResultBase64)
      : null;

    const finalResultBase64 = node.finalResultBase64 && node.finalResultBase64 !== node.blobBase64
      ? await storeBlob(`${nodeId}:final`, node.finalResultBase64)
      : undefined;

    const fullResult = node.finalResultBase64 ?? node.blobBase64;
    const thumbnail = node.finalResultThumbnailBase64 && node.finalResultThumbnailBase64 !== fullResult
      ? node.finalResultThumbnailBase64
      : null;

    const layerMask = node.layerMask ? {
      dataUrl: node.layerMask.dataUrl && node.layerMask.dataUrl.length > 50000
        ? await storeBlob(`${nodeId}:mask`, node.layerMask.dataUrl)
        : node.layerMask.dataUrl,
      width: node.layerMask.width,
      height: node.layerMask.height,
      updatedAt: node.layerMask.updatedAt,
    } : null;

    const referenceSnapshots = await Promise.all(
      (node.referenceSnapshots ?? []).map(async (ref, i) => {
        // A spread keeps nested reactive proxies, and IndexedDB refuses the whole save because of one.
        const serialized = serializeReferenceImage(ref);
        if (serialized.dataUrl.length > 50000) {
          serialized.dataUrl = await storeBlob(`${nodeId}:ref:${i}`, serialized.dataUrl);
        }
        return serialized;
      })
    );

    return {
      id: node.id,
      parentId: node.parentId ?? null,
      blobBase64,
      prompt: node.prompt,
      model: node.model,
      createdAt: node.createdAt,
      settings: node.settings ? { ...node.settings } : null,
      sourceUri: node.sourceUri ?? null,
      modificationBox: cloneModificationBox(node.modificationBox),
      referenceSnapshots,
      geminiResultBase64,
      generatedImageSize: cloneImageDimensions(node.generatedImageSize),
      finalImageSize: cloneImageDimensions(node.finalImageSize),
      layerMask,
      finalResultBase64,
      finalResultThumbnailBase64: thumbnail,
    };
  }

  async function serializeWorkspaceWithBlobs(workspace: Workspace): Promise<Workspace> {
    const slimNodes = await Promise.all(
      workspace.nodes.map(node => serializeImageNodeWithBlobs(node))
    );

    const slimRefs = await Promise.all(
      workspace.referenceImages.map(async (ref, i) => {
        const serialized = serializeReferenceImage(ref);
        if (serialized.dataUrl && serialized.dataUrl.length > 50000) {
          return { ...serialized, dataUrl: await storeBlob(`ws:${workspace.id}:ref:${i}`, serialized.dataUrl) };
        }
        return serialized;
      })
    );

    return {
      id: workspace.id,
      name: workspace.name,
      createdAt: workspace.createdAt,
      activeNodeId: workspace.activeNodeId ?? null,
      nodes: slimNodes,
      referenceImages: slimRefs,
    };
  }

  async function executeSave() {
    if (_saveInFlight) {
      _savePending = true;
      return;
    }
    _saveInFlight = true;
    try {
      const rawData = await Promise.all(
        workspaces.value.map(workspace => unopened.has(workspace.id)
          ? { ...toRaw(workspace) } : serializeWorkspaceWithBlobs(workspace))
      );
      await set('boldbrush_workspaces', rawData);
      isSaveFailing.value = false;
      await releaseUnusedBlobs(collectBlobRefs(rawData));
    } catch (e) {
      console.error("Failed to save workspaces to idb:", e);
      isSaveFailing.value = true;
    } finally {
      _saveInFlight = false;
      if (_savePending) {
        _savePending = false;
        void executeSave();
      }
    }
  }

  function saveToIdb() {
    if (_saveTimer !== null) clearTimeout(_saveTimer);
    _saveTimer = setTimeout(() => {
      _saveTimer = null;
      void executeSave();
    }, 500);
  }

  async function flushSaveToIdb() {
    if (_saveTimer !== null) {
      clearTimeout(_saveTimer);
      _saveTimer = null;
    }
    await executeSave();
  }

  async function loadField(key: string, value: string) {
    if (!isBlobRef(value)) return value;
    const source = await resolveBlob(value);
    trackExistingRef(key, value, source);
    return source;
  }

  async function resolveNodeBlobs(node: ImageNode): Promise<ImageNode> {
    const id = node.id;
    const mask = node.layerMask;
    return {
      ...node,
      blobBase64: await loadField(`${id}:blob`, node.blobBase64),
      geminiResultBase64: node.geminiResultBase64 && await loadField(`${id}:gemini`, node.geminiResultBase64),
      finalResultBase64: node.finalResultBase64 && await loadField(`${id}:final`, node.finalResultBase64),
      layerMask: mask && { ...mask, dataUrl: await loadField(`${id}:mask`, mask.dataUrl) },
      referenceSnapshots: await Promise.all((node.referenceSnapshots ?? []).map(async (ref, i) => ({
        ...ref, dataUrl: await loadField(`${id}:ref:${i}`, ref.dataUrl),
      }))),
    };
  }

  // Unopened workspaces retain their original serialized representation, even during saves.
  const unopened = new Set<string>();
  let selection = 0;

  async function openWorkspace(ws: Workspace) {
    const nodes = await Promise.all(ws.nodes.map(resolveNodeBlobs));
    const referenceImages = await Promise.all((ws.referenceImages ?? []).map(async (ref, i) => {
      if (!isBlobRef(ref.dataUrl)) return ref;
      return { ...ref, dataUrl: await loadField(`ws:${ws.id}:ref:${i}`, ref.dataUrl) };
    }));
    if (!unopened.delete(ws.id)) return;
    Object.assign(ws, normalizeWorkspace({ ...ws, nodes, referenceImages }));
  }

  // Hydration & Migration Logic
  async function hydrate() {
    try {
      // 1. Try to load workspace data
      let savedWorkspaces = await get<Workspace[]>('boldbrush_workspaces');

      if (savedWorkspaces && savedWorkspaces.length > 0) {
        workspaces.value = savedWorkspaces;
        for (const ws of savedWorkspaces) unopened.add(ws.id);
        const lastId = localStorage.getItem('boldbrush_active_workspace');
        await setActiveWorkspace(savedWorkspaces.find(ws => ws.id === lastId)?.id ?? savedWorkspaces[0].id);
      } else {
        // 2. Migration Layer: Check if legacy flat array exists
        const legacyNodes = await get<ImageNode[]>('boldbrush_history');
        if (legacyNodes && legacyNodes.length > 0) {
           const migratedWorkspace: Workspace = {
             id: 'legacy-' + Date.now().toString(),
             name: 'Legacy Project',
             createdAt: Date.now(),
             nodes: legacyNodes.map(node => normalizeImageNode(node)),
             activeNodeId: legacyNodes[legacyNodes.length - 1].id,
             referenceImages: []
            };
            workspaces.value = [migratedWorkspace];
            activeWorkspaceId.value = migratedWorkspace.id;
           await flushSaveToIdb();
        } else {
           // 3. Complete new install: Create default empty workspace
           createWorkspace('Session 001');
        }
      }
    } catch(e) {
      console.error('Hydration failed:', e);
    } finally {
      isHydrated.value = true;
    }
  }

  // Initialize
  hydrate();

  // Workspace Actions
  function createWorkspace(name: string) {
    const ws: Workspace = {
      id: Date.now().toString(),
      name: name,
      createdAt: Date.now(),
      nodes: [],
      activeNodeId: null,
      referenceImages: []
    };
    workspaces.value.unshift(ws); // put new at top
    void setActiveWorkspace(ws.id);
    saveToIdb();
  }

  async function setActiveWorkspace(id: string) {
    const ws = workspaces.value.find(w => w.id === id);
    if (!ws) return;
    const request = ++selection;
    try {
      if (unopened.has(id)) await openWorkspace(ws);
      if (request !== selection || !workspaces.value.includes(ws)) return;
      activeWorkspaceId.value = id;
      localStorage.setItem('boldbrush_active_workspace', id);
    } catch (error) {
      console.error('Unable to open workspace:', error);
    }
  }

  function deleteWorkspace(id: string) {
    const deleted = workspaces.value.find(w => w.id === id);
    if (unopened.delete(id)) discardBlobRefs(collectBlobRefs(toRaw(deleted)));
    workspaces.value = workspaces.value.filter(w => w.id !== id);
    if (workspaces.value.length === 0) {
      createWorkspace('Session 002');
    } else if (activeWorkspaceId.value === id) {
      activeWorkspaceId.value = null;
      void setActiveWorkspace(workspaces.value[0].id);
    }
    saveToIdb();
  }

  function renameWorkspace(id: string, newName: string) {
    const ws = workspaces.value.find(w => w.id === id);
    if (ws) {
       ws.name = newName;
       saveToIdb();
    }
  }

  // Node Actions
  function addNode(node: ImageNodeInput, targetWorkspaceId?: string, original?: Blob): string | null {
    let ws = activeWorkspace.value;
    if (targetWorkspaceId) {
       ws = workspaces.value.find(w => w.id === targetWorkspaceId) || null;
    }
    if (!ws) return null;

    // Assign a collision-safe id unless the caller supplied one (batch-safe).
    const stored = normalizeImageNode({ ...node, id: node.id || createNodeId() });
    if (original) imports.set(stored, original);
    ws.nodes.push(stored);
    ws.activeNodeId = stored.id;
    saveToIdb();
    return stored.id;
  }

  function setActiveNode(id: string | null) {
    if (!activeWorkspace.value) return;
    activeWorkspace.value.activeNodeId = id;
    saveToIdb();
  }

  function setNodeLayerMask(nodeId: string, mask: LayerMaskInput | null) {
    if (!activeWorkspace.value) return;
    const node = activeWorkspace.value.nodes.find(entry => entry.id === nodeId);
    if (!node) return;

    node.layerMask = normalizeLayerMask(mask);
    saveToIdb();
  }
  
  function deleteNodeAndChildren(nodeId: string) {
    if (!activeWorkspace.value) return;
    
    const nodesToDelete = new Set<string>();
    const queue = [nodeId];
    
    while(queue.length > 0) {
      const current = queue.shift()!;
      nodesToDelete.add(current);
      const children = activeWorkspace.value.nodes.filter(n => n.parentId === current);
      queue.push(...children.map(c => c.id));
    }
    
    activeWorkspace.value.nodes = activeWorkspace.value.nodes.filter(n => !nodesToDelete.has(n.id));
    
    // Reset active node if it got swept up in the deletion
    if (activeWorkspace.value.activeNodeId && nodesToDelete.has(activeWorkspace.value.activeNodeId)) {
        // Fallback to the latest remaining node, if any
        if (activeWorkspace.value.nodes.length > 0) {
           activeWorkspace.value.activeNodeId = activeWorkspace.value.nodes[activeWorkspace.value.nodes.length - 1].id;
        } else {
           activeWorkspace.value.activeNodeId = null;
        }
    }
    
    saveToIdb();
  }

  function addReferenceImage(reference: ReferenceImageInput) {
    if (!activeWorkspace.value) return;
    if (activeWorkspace.value.referenceImages.length < 14) {
      activeWorkspace.value.referenceImages.push(normalizeReferenceImage(reference));
      saveToIdb();
    }
  }

  function prependReferenceImage(reference: ReferenceImageInput) {
    if (!activeWorkspace.value) return;
    activeWorkspace.value.referenceImages.unshift(normalizeReferenceImage(reference));
    if (activeWorkspace.value.referenceImages.length > 14) {
      activeWorkspace.value.referenceImages.splice(14);
    }
    saveToIdb();
  }

  function setPrimaryReferenceImage(reference: ReferenceImageInput) {
    if (!activeWorkspace.value) return;

    const normalizedReference = normalizeReferenceImage(reference);
    if (activeWorkspace.value.referenceImages.length === 0) {
      activeWorkspace.value.referenceImages.unshift(normalizedReference);
    } else {
      activeWorkspace.value.referenceImages[0] = normalizedReference;
    }

    saveToIdb();
  }

  function removeReferenceImage(index: number) {
    if (!activeWorkspace.value) return;
    activeWorkspace.value.referenceImages.splice(index, 1);
    saveToIdb();
  }

  function clearReferenceImages() {
    if (!activeWorkspace.value) return;
    activeWorkspace.value.referenceImages = [];
    saveToIdb();
  }

  return { 
    workspaces, 
    activeWorkspaceId, 
    activeWorkspace,
    nodes, 
    activeNodeId, 
    referenceImages, 
    apiKey, 
    isHydrated,
    isSaveFailing,
    setApiKey,
    createWorkspace,
    setActiveWorkspace,
    deleteWorkspace,
    renameWorkspace,
    addNode, 
    setActiveNode, 
    setNodeLayerMask,
    deleteNodeAndChildren,
    addReferenceImage,
    prependReferenceImage,
    setPrimaryReferenceImage,
    removeReferenceImage,
    clearReferenceImages 
  };
});
