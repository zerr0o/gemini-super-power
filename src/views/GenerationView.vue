<script setup lang="ts">
import { ref, nextTick, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { Brush, ChevronDown, ChevronUp, Eye, EyeOff, Type, Search, Loader2, Info, RotateCcw, Undo2, X, Upload, Image as ImageIcon, Star } from 'lucide-vue-next';
import CanvasSelection, {
  type CropConfirmAction,
  type CropData,
  type MaskEditableLayer,
  type MaskEditorState,
} from '../components/CanvasSelection.vue';
import { useAppStore } from '../stores/appStore';
import type { ImageDimensions, ImageNode, LayerMaskPayload, ReferenceImageAsset } from '../stores/appStore';
import { generateImage, ASPECT_RATIO_VALUES, getSupportedAspectRatios, getSupportedResolutions } from '../services/geminiService';
import type { GenerationParams, AspectRatio, Resolution, GenerationModel, ThinkingLevel } from '../services/geminiService';
import { getImageDimensionsFromDataUrl, resolveNodeFinalImageSize } from '../services/imageDimensions';
import { buildBranchLayerStack, buildNodeLineage, type BranchLayerStack } from '../services/layerExport';
import { canvasToDataUrl, loadCachedImage, renderLayerComposite } from '../services/layerRendering';
import { buildPixelDensitySummary } from '../services/pixelDensity';

const props = withDefaults(defineProps<{
  isActive?: boolean;
  isShortcutSuspended?: boolean;
}>(), {
  isActive: false,
  isShortcutSuspended: false,
});

const store = useAppStore();

const prompt = ref('');
const model = ref<GenerationModel>('gemini-3.1-flash-image-preview');
const isAutoRatio = ref(true);
const aspectRatio = ref<AspectRatio>('16:9');
const resolution = ref<Resolution>('2K');
const isAutoResolution = ref(true);
const isGenerating = ref(false);
const errorMsg = ref('');
const variationCount = ref(1);
const generationProgress = ref<{ done: number; total: number } | null>(null);
const useSearchGrounding = ref(false);
const thinkingLevel = ref<ThinkingLevel>('Minimal');

const ALL_RESOLUTION_STEPS: { label: string; value: Resolution; px: number; flashOnly?: boolean }[] = [
  { label: '512', value: '512', px: 512, flashOnly: true },
  { label: '1K', value: '1K', px: 1024 },
  { label: '2K', value: '2K', px: 2048 },
  { label: '4K', value: '4K', px: 4096 },
];

const branchLayerStack = ref<BranchLayerStack | null>(null);
const isLayerStackLoading = ref(false);
const lineagePreviewImages = ref<Record<string, string>>({});
const lineagePreviewThumbnails = ref<Record<string, string>>({});
const activeSidebarTab = ref<'prompt' | 'mask'>('prompt');
const isMaskEditorEnabled = ref(false);
const selectedMaskLayerNodeId = ref<string | null>(null);
const maskBrushMode = ref<'hide' | 'reveal'>('hide');
const maskBrushRadius = ref(56);
const maskBrushHardness = ref(0.72);
const isMaskViewEnabled = ref(false);
const isMaskBorderVisible = ref(false);
const maskEditorState = ref<MaskEditorState>({
  canUndo: false,
  hasMask: false,
  isDirty: false,
  targetNodeId: null,
});

const supportedAspectRatios = computed(() => getSupportedAspectRatios(model.value));
const supportedResolutions = computed(() => getSupportedResolutions(model.value));
const activeImageNode = computed(() => store.nodes.find(n => n.id === store.activeNodeId) || null);
const activeLineageNodes = computed(() => buildNodeLineage(store.nodes, store.activeNodeId));
const activeLineageMaskVersion = computed(() =>
  activeLineageNodes.value.map(node => `${node.id}:${node.layerMask?.updatedAt ?? 0}`).join('|')
);
const displayedCanvasImageSrc = computed(() => {
  const stack = branchLayerStack.value;
  if (stack && stack.activeNodeId === store.activeNodeId) {
    return stack.finalCompositeDataUrl;
  }
  return activeImageNode.value?.blobBase64 || '';
});
const primaryReference = computed(() => store.referenceImages[0] || null);
const secondaryReferences = computed(() => store.referenceImages.slice(1));
const hasExplicitPrimaryReference = computed(() => !!primaryReference.value);
const canAddSecondaryReference = computed(() => store.referenceImages.length < 14);
const implicitPrimaryReference = computed<ReferenceImageAsset | null>(() => {
  const activeNode = activeImageNode.value;
  const implicitImageSrc = displayedCanvasImageSrc.value;
  if (!activeNode || !implicitImageSrc) return null;

  return createReferenceAsset(implicitImageSrc, 'implicit-node', {
    sourceUri: activeNode.sourceUri ?? null,
    sourceNodeId: activeNode.id,
  });
});
const displayedPrimaryReference = computed(() => primaryReference.value || implicitPrimaryReference.value);
const isPrimaryReferenceImplicit = computed(() => !primaryReference.value && !!implicitPrimaryReference.value);
const hasSelectionZone = computed(() => selectionNaturalW.value > 0 && selectionNaturalH.value > 0);
const isPrimaryReferenceFullImageFallback = computed(() =>
  isPrimaryReferenceImplicit.value && !hasSelectionZone.value
);
// The A-hold previewer mirrors the two-axis history graph: rows are
// generations (Up/Down), tiles within a row are sibling variations
// (Left/Right). One piece of state drives everything: the previewed node.
const previewedNodeId = ref<string | null>(null);
const previewPathNodes = computed(() =>
  previewedNodeId.value ? buildNodeLineage(store.nodes, previewedNodeId.value) : []
);
const previewLineageNode = computed(() =>
  previewPathNodes.value[previewPathNodes.value.length - 1] ?? null
);

const nodesByParent = computed(() => {
  const map = new Map<string | null, ImageNode[]>();
  for (const node of store.nodes) {
    const key = node.parentId ?? null;
    const list = map.get(key) ?? [];
    list.push(node);
    map.set(key, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }
  return map;
});

function siblingsOfParent(parentId: string | null): ImageNode[] {
  return nodesByParent.value.get(parentId) ?? [];
}

interface PreviewRow {
  ids: string[];
  selectedId: string | null;
  isChildRow: boolean;
}

const previewRows = computed<PreviewRow[]>(() => {
  const path = previewPathNodes.value;
  if (path.length === 0) return [];

  const rows: PreviewRow[] = [];
  let parentId: string | null = null;
  for (const pathNode of path) {
    rows.push({
      ids: siblingsOfParent(parentId).map(node => node.id),
      selectedId: pathNode.id,
      isChildRow: false,
    });
    parentId = pathNode.id;
  }

  const children = siblingsOfParent(parentId);
  if (children.length > 0) {
    rows.push({ ids: children.map(node => node.id), selectedId: null, isChildRow: true });
  }
  return rows;
});

function selectPreviewTile(tileId: string) {
  previewedNodeId.value = tileId;
}

const previewSiblingInfo = computed(() => {
  const node = previewLineageNode.value;
  if (!node) return null;
  const siblings = siblingsOfParent(node.parentId ?? null);
  if (siblings.length < 2) return null;
  const position = siblings.findIndex(sibling => sibling.id === node.id);
  return { index: position + 1, total: siblings.length };
});
const previewLineageImageSrc = computed(() => {
  const previewNode = previewLineageNode.value;
  if (!previewNode) return null;

  return lineagePreviewImages.value[previewNode.id]
    || previewNode.finalResultBase64
    || previewNode.blobBase64;
});
const previewLineageLabel = computed(() => {
  const previewNode = previewLineageNode.value;
  if (!previewNode) return '';

  let label: string;
  if (previewPathNodes.value.length === 1) {
    label = 'Root';
  } else if (previewNode.id === activeImageNode.value?.id) {
    label = 'Current';
  } else {
    label = `Step ${previewPathNodes.value.length}`;
  }

  const siblings = previewSiblingInfo.value;
  return siblings ? `Var ${siblings.index}/${siblings.total} · ${label}` : label;
});

const previewTileCount = computed(() =>
  previewRows.value.reduce((sum, row) => sum + row.ids.length, 0)
);
const isShowingLineageTimeline = computed(() =>
  isShowingParentPreview.value && previewTileCount.value > 1
);
const workspaceName = computed(() => store.activeWorkspace?.name || 'workspace');
const editableMaskLayers = computed<MaskEditableLayer[]>(() =>
  (branchLayerStack.value?.layers ?? []).map(layer => ({
    nodeId: layer.nodeId,
    left: layer.left,
    top: layer.top,
    width: layer.width,
    height: layer.height,
    sourceDataUrl: layer.sourceDataUrl,
    layerMask: layer.layerMask ?? null,
  }))
);
const availableMaskLayers = computed(() => {
  const layers = branchLayerStack.value?.layers;
  if (!layers || layers.length === 0) return [];
  const reversed = new Array(layers.length);
  for (let i = 0; i < layers.length; i++) reversed[i] = layers[layers.length - 1 - i];
  return reversed;
});
const selectedMaskLayer = computed(() =>
  branchLayerStack.value?.layers.find(layer => layer.nodeId === selectedMaskLayerNodeId.value) || null
);
const canEditMasks = computed(() => availableMaskLayers.value.length > 0);
const selectedMaskLayerLabel = computed(() => {
  const layer = selectedMaskLayer.value;
  if (!layer) return 'No layer selected';
  if (layer.index === 0) return 'Root layer';
  return `${layer.name} · ${layer.width}x${layer.height}`;
});

function normalizeAspectRatioForModel(value: AspectRatio, currentModel: GenerationModel): AspectRatio {
  const supported = getSupportedAspectRatios(currentModel);
  if (supported.includes(value)) return value;

  let closest = supported[0];
  let minDiff = Infinity;
  for (const candidate of supported) {
    const diff = Math.abs(ASPECT_RATIO_VALUES[candidate] - ASPECT_RATIO_VALUES[value]);
    if (diff < minDiff) {
      minDiff = diff;
      closest = candidate;
    }
  }
  return closest;
}

function normalizeResolutionForModel(value: Resolution, currentModel: GenerationModel): Resolution {
  const supported = getSupportedResolutions(currentModel);
  if (supported.includes(value)) return value;

  const currentStep = ALL_RESOLUTION_STEPS.find(step => step.value === value);
  if (currentStep) {
    const nextSupported = ALL_RESOLUTION_STEPS.find(step => supported.includes(step.value) && step.px >= currentStep.px);
    if (nextSupported) return nextSupported.value;
  }

  return supported[supported.length - 1];
}

function autoResolutionFromPx(longestSidePx: number, currentModel: GenerationModel): Resolution {
  const supported = getSupportedResolutions(currentModel);
  for (const step of ALL_RESOLUTION_STEPS) {
    if (!supported.includes(step.value)) continue;
    if (longestSidePx <= step.px) return step.value;
  }
  return supported[supported.length - 1];
}

const RESOLUTION_STEPS = computed(() =>
  ALL_RESOLUTION_STEPS.filter(step => supportedResolutions.value.includes(step.value))
);

const selectionNaturalW = ref(0);
const selectionNaturalH = ref(0);
const isHoldingParentPreviewKey = ref(false);
const isShowingParentPreview = ref(false);
const suppressParentPreviewUntilKeyup = ref(false);
const activeCropData = ref<CropData | null>(null);
const canvasView = ref({ zoom: 1, zoomPercent: 100, canPan: false });

const canvasRef = ref<any>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const refFileInput = ref<HTMLInputElement | null>(null);
const THUMBNAIL_MAX_SIDE = 256;
const activeImageFinalSize = ref<ImageDimensions | null>(null);
const isDensityOverlayEnabled = ref(false);
const densityOverlaySrc = ref<string | null>(null);
const densitySummary = ref<Awaited<ReturnType<typeof buildPixelDensitySummary>> | null>(null);
const densityOverlayOpacity = ref(0.7);
const isDensityPanelCollapsed = ref(true);

const workAreaSize = computed(() => {
  if (activeCropData.value) {
    return {
      width: activeCropData.value.w,
      height: activeCropData.value.h,
    };
  }

  if (selectionNaturalW.value > 0 && selectionNaturalH.value > 0) {
    return {
      width: selectionNaturalW.value,
      height: selectionNaturalH.value,
    };
  }

  if (activeImageFinalSize.value) {
    return {
      width: activeImageFinalSize.value.width,
      height: activeImageFinalSize.value.height,
    };
  }

  return null;
});

function handleSelectionPx(w: number, h: number) {
  selectionNaturalW.value = w;
  selectionNaturalH.value = h;
}

function handleCanvasView(state: { zoom: number; zoomPercent: number; canPan: boolean }) {
  canvasView.value = state;
}

function zoomInCanvas() {
  canvasRef.value?.zoomIn?.();
}

function zoomOutCanvas() {
  canvasRef.value?.zoomOut?.();
}

function resetCanvasView() {
  canvasRef.value?.resetView?.();
}

function formatDensity(value: number | null | undefined) {
  if (!value || !Number.isFinite(value)) return '--';
  return `${value.toFixed(value >= 10 ? 1 : 2)}x`;
}

function formatOpacity(value: number) {
  return `${Math.round(value * 100)}%`;
}

function formatMaskLayerOption(layer: BranchLayerStack['layers'][number]) {
  const promptLabel = layer.prompt?.trim() || (layer.index === 0 ? 'Base Image' : 'Untitled layer');
  return `#${layer.index + 1} · ${promptLabel}`;
}

function syncSelectedMaskLayer() {
  const stack = branchLayerStack.value;
  if (!stack || stack.layers.length === 0) {
    selectedMaskLayerNodeId.value = null;
    return;
  }

  if (selectedMaskLayerNodeId.value && stack.layers.some(layer => layer.nodeId === selectedMaskLayerNodeId.value)) {
    return;
  }

  selectedMaskLayerNodeId.value = stack.layers[stack.layers.length - 1].nodeId;
}

function syncMaskEditorEnabledFromSelection() {
  const hasSavedMask = !!selectedMaskLayer.value?.layerMask?.dataUrl;
  isMaskEditorEnabled.value = hasSavedMask;
  if (hasSavedMask) {
    canvasRef.value?.cancelCrop?.();
    resetTransientSelectionState();
  } else {
    isMaskViewEnabled.value = false;
  }
}

function setSidebarTab(nextTab: 'prompt' | 'mask') {
  activeSidebarTab.value = nextTab;
  if (nextTab !== 'mask' && isMaskEditorEnabled.value) {
    setMaskEditorEnabled(false);
    return;
  }

  if (nextTab === 'mask' && canEditMasks.value) {
    setMaskEditorEnabled(true);
  }
}

function setMaskEditorEnabled(nextValue: boolean) {
  isMaskEditorEnabled.value = nextValue;
  if (!nextValue) {
    isMaskViewEnabled.value = false;
    return;
  }

  activeSidebarTab.value = 'mask';
  canvasRef.value?.cancelCrop?.();
  resetTransientSelectionState();
}

function handleMaskUpdated(payload: { nodeId: string; mask: LayerMaskPayload | null }) {
  store.setNodeLayerMask(payload.nodeId, payload.mask);
}

function handleMaskStateChange(state: MaskEditorState) {
  maskEditorState.value = state;
}

function undoMaskStroke() {
  canvasRef.value?.undoMaskStroke?.();
}

function resetSelectedMask() {
  canvasRef.value?.resetMaskStroke?.();
}

defineExpose({ setSidebarTab })

function getNodePreviewImage(
  node: { id: string; finalResultThumbnailBase64?: string | null; finalResultBase64?: string | null; blobBase64: string },
) {
  return lineagePreviewThumbnails.value[node.id]
    || lineagePreviewImages.value[node.id]
    || chainFallbackThumbs.value[node.id]
    || node.finalResultThumbnailBase64
    || node.finalResultBase64
    || node.blobBase64;
}

function tilePreview(tileId: string) {
  const node = store.nodes.find(candidate => candidate.id === tileId);
  return node ? getNodePreviewImage(node) : '';
}

function clampIndex(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function removePrimaryReference() {
  if (!primaryReference.value) return;
  store.removeReferenceImage(0);
  activeCropData.value = null;
  selectionNaturalW.value = 0;
  selectionNaturalH.value = 0;
}

function startLineagePreview() {
  const path = activeLineageNodes.value;
  if (path.length === 0) return;
  // Open one step up from the current node; at the root, preview the root.
  const target = path.length > 1 ? path[path.length - 2] : path[0];
  previewedNodeId.value = target.id;
  isShowingParentPreview.value = true;
}

function movePreviewVertical(direction: -1 | 1) {
  const node = previewLineageNode.value;
  if (!node) return;

  if (direction === -1) {
    const parent = node.parentId
      ? store.nodes.find(candidate => candidate.id === node.parentId)
      : null;
    if (parent) previewedNodeId.value = parent.id;
    return;
  }

  const children = siblingsOfParent(node.id);
  if (children.length > 0) {
    previewedNodeId.value = children[0].id;
  }
}

function movePreviewHorizontal(direction: -1 | 1) {
  const node = previewLineageNode.value;
  if (!node) return;

  const siblings = siblingsOfParent(node.parentId ?? null);
  if (siblings.length < 2) return;

  const position = siblings.findIndex(sibling => sibling.id === node.id);
  const target = siblings[clampIndex(position + direction, 0, siblings.length - 1)];
  if (target && target.id !== node.id) {
    previewedNodeId.value = target.id;
  }
}

function hideLineagePreview() {
  isShowingParentPreview.value = false;
  previewedNodeId.value = null;
}

const treePanelRef = ref<HTMLDivElement | null>(null);
const chainFallbackThumbs = ref<Record<string, string>>({});
let chainThumbsToken = 0;

// Variant branches are not part of the active branch stack, so their preview
// composites never get preloaded. Build lightweight thumbs for whatever path
// is being previewed so every tile always has a real image.
async function ensureChainFallbackThumbs(nodes: ImageNode[]) {
  const token = ++chainThumbsToken;
  const entries = await Promise.all(
    nodes.map(async node => {
      if (lineagePreviewThumbnails.value[node.id] || chainFallbackThumbs.value[node.id]) return null;
      const source = node.finalResultBase64 || node.blobBase64;
      if (!source) return null;
      try {
        return [node.id, await createThumbnailDataUrl(source)] as [string, string];
      } catch {
        return null;
      }
    }),
  );
  if (token !== chainThumbsToken) return;

  const next = { ...chainFallbackThumbs.value };
  for (const entry of entries) {
    if (entry) next[entry[0]] = entry[1];
  }
  chainFallbackThumbs.value = next;
}

function centerPreviewedStep() {
  const panel = treePanelRef.value;
  const node = previewLineageNode.value;
  if (!panel || !node) return;
  panel
    .querySelector<HTMLElement>(`[data-step-id="${node.id}"]`)
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}

watch(previewedNodeId, () => {
  void ensureChainFallbackThumbs(previewPathNodes.value);
  void nextTick(() => centerPreviewedStep());
});

function createReferenceId() {
  return `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function createReferenceAsset(
  dataUrl: string,
  kind: ReferenceImageAsset['kind'],
  options: {
    sourceUri?: string | null;
    sourceNodeId?: string | null;
  } = {},
): ReferenceImageAsset {
  return {
    id: createReferenceId(),
    dataUrl,
    sourceUri: options.sourceUri ?? null,
    sourceNodeId: options.sourceNodeId ?? null,
    kind,
  };
}

function cloneReferenceAsset(reference: ReferenceImageAsset): ReferenceImageAsset {
  return { ...reference };
}

function getFileSourceUri(file: File | null | undefined): string | null {
  const rawPath = (file as (File & { path?: string }) | null | undefined)?.path;
  if (!rawPath) return null;

  const normalizedPath = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return encodeURI(`file:///${normalizedPath}`);
}

function buildModificationBox(crop: CropData | null) {
  if (!crop) return null;

  return {
    x: crop.x,
    y: crop.y,
    w: crop.w,
    h: crop.h,
    originalWidth: crop.originalWidth,
    originalHeight: crop.originalHeight,
  };
}

async function createThumbnailDataUrl(sourceDataUrl: string, maxSide = THUMBNAIL_MAX_SIDE): Promise<string> {
  const img = await loadCachedImage(sourceDataUrl);
  const longestSide = Math.max(img.naturalWidth, img.naturalHeight);
  if (!Number.isFinite(longestSide) || longestSide <= 0 || longestSide <= maxSide) {
    return sourceDataUrl;
  }

  const scale = maxSide / longestSide;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));

  const ctx = canvas.getContext('2d');
  if (!ctx) return sourceDataUrl;

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvasToDataUrl(canvas);
}

const displayedResolution = computed<Resolution>(() => {
  if (!isAutoResolution.value) return normalizeResolutionForModel(resolution.value, model.value);
  const area = workAreaSize.value;
  const longestSide = area ? Math.max(area.width, area.height) : 0;
  if (longestSide < 1) return normalizeResolutionForModel(resolution.value, model.value);
  return autoResolutionFromPx(longestSide, model.value);
});

watch(model, (nextModel) => {
  aspectRatio.value = normalizeAspectRatioForModel(aspectRatio.value, nextModel);
  resolution.value = normalizeResolutionForModel(resolution.value, nextModel);
});

watch(
  () => activeImageNode.value?.id || null,
  async (_nodeId, _previousNodeId, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });

    if (!activeImageNode.value) {
      activeImageFinalSize.value = null;
      return;
    }

    const size = await resolveNodeFinalImageSize(activeImageNode.value);
    if (!cancelled) {
      activeImageFinalSize.value = size;
    }
  },
  { immediate: true },
);

watch(
  () => [
    store.activeNodeId,
    activeLineageNodes.value.map(n => n.id).join(':'),
    isMaskEditorEnabled.value ? null : activeLineageMaskVersion.value,
  ],
  async (_state, _previousState, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });

    if (isMaskEditorEnabled.value) return;

    if (!store.activeNodeId) {
      branchLayerStack.value = null;
      selectedMaskLayerNodeId.value = null;
      isLayerStackLoading.value = false;
      return;
    }

    isLayerStackLoading.value = true;

    try {
      const nextStack = await buildBranchLayerStack(store.nodes, store.activeNodeId, workspaceName.value);
      if (!cancelled) {
        branchLayerStack.value = nextStack;
        syncSelectedMaskLayer();
      }
    } catch {
      if (!cancelled) {
        branchLayerStack.value = null;
        selectedMaskLayerNodeId.value = null;
      }
    } finally {
      if (!cancelled) {
        isLayerStackLoading.value = false;
      }
    }
  },
  { immediate: true },
);

const _previewCache = new Map<string, { imageDataUrl: string; thumbDataUrl: string }>();
let _previewTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => [
    branchLayerStack.value?.activeNodeId ?? null,
    branchLayerStack.value?.documentWidth ?? 0,
    branchLayerStack.value?.documentHeight ?? 0,
    branchLayerStack.value?.layers.map(layer => `${layer.nodeId}:${layer.layerMask?.updatedAt ?? 0}`).join('|') ?? '',
  ],
  (_state, _previousState, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
      if (_previewTimer !== null) { clearTimeout(_previewTimer); _previewTimer = null; }
    });

    const stack = branchLayerStack.value;
    if (!stack) {
      lineagePreviewImages.value = {};
      lineagePreviewThumbnails.value = {};
      _previewCache.clear();
      return;
    }

    if (_previewTimer !== null) clearTimeout(_previewTimer);
    _previewTimer = setTimeout(async () => {
      _previewTimer = null;
      if (cancelled) return;

      try {
        const layerKeys = stack.layers.map(
          layer => `${layer.nodeId}:${layer.layerMask?.updatedAt ?? 0}`,
        );

        const compositePromises: Array<Promise<[string, string, string]>> = stack.layers.map(
          async (layer, index) => {
            const cacheKey = layerKeys.slice(0, index + 1).join('|');
            const cached = _previewCache.get(cacheKey);
            if (cached) return [layer.nodeId, cached.imageDataUrl, cacheKey] as [string, string, string];

            if (index === stack.layers.length - 1) {
              return [layer.nodeId, stack.finalCompositeDataUrl, cacheKey] as [string, string, string];
            }
            const canvas = await renderLayerComposite(
              stack.layers.slice(0, index + 1),
              stack.documentWidth,
              stack.documentHeight,
            );
            return [layer.nodeId, await canvasToDataUrl(canvas), cacheKey] as [string, string, string];
          },
        );

        const results = await Promise.all(compositePromises);
        if (cancelled) return;

        const thumbPromises = results.map(
          async ([nodeId, dataUrl, cacheKey]) => {
            const cached = _previewCache.get(cacheKey);
            if (cached) return [nodeId, cached.thumbDataUrl, dataUrl, cacheKey] as [string, string, string, string];
            const thumb = await createThumbnailDataUrl(dataUrl);
            return [nodeId, thumb, dataUrl, cacheKey] as [string, string, string, string];
          },
        );

        const thumbResults = await Promise.all(thumbPromises);
        if (cancelled) return;

        const validKeys = new Set<string>();
        const imageEntries: Array<[string, string]> = [];
        const thumbnailEntries: Array<[string, string]> = [];

        for (const [nodeId, thumb, imageDataUrl, cacheKey] of thumbResults) {
          imageEntries.push([nodeId, imageDataUrl]);
          thumbnailEntries.push([nodeId, thumb]);
          _previewCache.set(cacheKey, { imageDataUrl, thumbDataUrl: thumb });
          validKeys.add(cacheKey);
        }

        for (const key of _previewCache.keys()) {
          if (!validKeys.has(key)) _previewCache.delete(key);
        }

        lineagePreviewImages.value = Object.fromEntries(imageEntries);
        lineagePreviewThumbnails.value = Object.fromEntries(thumbnailEntries);
      } catch {
        if (!cancelled) {
          lineagePreviewImages.value = {};
          lineagePreviewThumbnails.value = {};
        }
      }
    }, 150);
  },
  { immediate: true },
);

let _densityTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => [
    store.activeNodeId,
    activeLineageNodes.value.map(n => n.id).join(':'),
  ],
  (_state, _previousState, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
      if (_densityTimer !== null) { clearTimeout(_densityTimer); _densityTimer = null; }
    });

    if (!store.activeNodeId) {
      densityOverlaySrc.value = null;
      densitySummary.value = null;
      return;
    }

    if (_densityTimer !== null) clearTimeout(_densityTimer);
    _densityTimer = setTimeout(async () => {
      _densityTimer = null;
      const summary = await buildPixelDensitySummary(store.nodes, store.activeNodeId);
      if (!cancelled) {
        densitySummary.value = summary;
        densityOverlaySrc.value = summary?.overlayDataUrl || null;
      }
    }, 800);
  },
  { immediate: true },
);

function resetTransientSelectionState() {
  activeCropData.value = null;
  selectionNaturalW.value = 0;
  selectionNaturalH.value = 0;
}

function resetParentPreviewState() {
  isHoldingParentPreviewKey.value = false;
  hideLineagePreview();
  suppressParentPreviewUntilKeyup.value = false;
}

function handleCrop(data: CropData, action: CropConfirmAction = 'replace-primary') {
  const sourceNode = activeImageNode.value;
  errorMsg.value = '';
  const cropReference = createReferenceAsset(data.base64, 'crop', {
    sourceUri: sourceNode?.sourceUri ?? null,
    sourceNodeId: sourceNode?.id ?? null,
  });

  if (action === 'add-secondary' && hasExplicitPrimaryReference.value) {
    if (!canAddSecondaryReference.value) {
      errorMsg.value = 'Reference limit reached. Remove one before adding another.';
      return;
    }

    store.addReferenceImage(cropReference);
    return;
  }

  store.setPrimaryReferenceImage(cropReference);
  activeCropData.value = data;
}

async function compositeImage(baseImg64: string, overlayImg64: string, crop: CropData): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = crop.originalWidth;
  canvas.height = crop.originalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas ctx null');

  const [baseImg, overlayImg] = await Promise.all([
    loadCachedImage(baseImg64),
    loadCachedImage(overlayImg64),
  ]);

  ctx.drawImage(baseImg, 0, 0);
  ctx.drawImage(overlayImg, crop.x, crop.y, crop.w, crop.h);
  return canvasToDataUrl(canvas);
}

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms));
}

const generateButtonLabel = computed(() => {
  if (!isGenerating.value) return 'Generate Art';
  const progress = generationProgress.value;
  if (progress && progress.total > 1) {
    return `Generating\u2026 ${progress.done}/${progress.total}`;
  }
  return 'Generating...';
});

async function onGenerate() {
  if (!prompt.value) return;

  if (canvasRef.value?.hasActiveSelection) {
    await canvasRef.value.finalizeCrop();
    await nextTick();
  }

  const activeNode = activeImageNode.value;
  const generationBaseImage = displayedCanvasImageSrc.value || activeNode?.blobBase64 || null;
  const generationReferences: ReferenceImageAsset[] = store.referenceImages.length === 0 && activeNode && generationBaseImage
    ? [createReferenceAsset(generationBaseImage, 'implicit-node', {
        sourceUri: activeNode.sourceUri ?? null,
        sourceNodeId: activeNode.id,
      })]
    : store.referenceImages.map(reference => cloneReferenceAsset(reference));

  const safeAspectRatio = normalizeAspectRatioForModel(aspectRatio.value, model.value);
  let effectiveResolution = normalizeResolutionForModel(resolution.value, model.value);

  if (safeAspectRatio !== aspectRatio.value) {
    aspectRatio.value = safeAspectRatio;
  }

  if (effectiveResolution !== resolution.value) {
    resolution.value = effectiveResolution;
  }

  if (isAutoResolution.value && activeNode?.blobBase64) {
    if (activeCropData.value) {
      const longestSide = Math.max(activeCropData.value.w, activeCropData.value.h);
      effectiveResolution = autoResolutionFromPx(longestSide, model.value);
    } else {
      const img = canvasRef.value?.imageRef ?? null;
      if (img) {
        const longestSide = Math.max((img as HTMLImageElement).naturalWidth, (img as HTMLImageElement).naturalHeight);
        effectiveResolution = autoResolutionFromPx(longestSide, model.value);
      }
    }
  }

  const generationParams: GenerationParams = {
    apiKey: store.apiKey,
    prompt: prompt.value,
    model: model.value,
    aspectRatio: safeAspectRatio,
    resolution: effectiveResolution,
    referenceImages: generationReferences.map(reference => reference.dataUrl),
    useSearchGrounding: useSearchGrounding.value,
    thinkingLevel: model.value === 'gemini-3.1-flash-image-preview' ? thinkingLevel.value : undefined,
  };

  const generationWorkspaceId = store.activeWorkspaceId;
  const generationParentId = store.activeNodeId;
  const generationCropData = activeCropData.value;
  const generationBaseNodeBlob = generationBaseImage;
  const generationPrompt = prompt.value;

  const total = Math.max(1, variationCount.value);
  isGenerating.value = true;
  errorMsg.value = '';
  generationProgress.value = { done: 0, total };

  // Runs one variation end-to-end and returns the created node id.
  const runOneVariation = async (index: number): Promise<string | null> => {
    // Stagger launches to stay friendly with API rate limits.
    if (index > 0) {
      await sleep(500 * index);
    }

    const resultBase64 = await generateImage(generationParams);
    const generatedImageSize = await getImageDimensionsFromDataUrl(resultBase64);

    let finalBase64 = resultBase64;
    let finalImageSize = generatedImageSize;

    if (generationCropData && generationBaseNodeBlob) {
      finalBase64 = await compositeImage(generationBaseNodeBlob, resultBase64, generationCropData);
      finalImageSize = {
        width: generationCropData.originalWidth,
        height: generationCropData.originalHeight,
      };
    }

    const finalResultThumbnailBase64 = await createThumbnailDataUrl(finalBase64);

    return store.addNode({
      parentId: generationParentId,
      blobBase64: finalBase64,
      prompt: generationPrompt,
      model: model.value,
      createdAt: Date.now(),
      sourceUri: null,
      modificationBox: buildModificationBox(generationCropData),
      referenceSnapshots: generationReferences,
      geminiResultBase64: resultBase64,
      generatedImageSize,
      finalImageSize,
      finalResultThumbnailBase64,
    }, generationWorkspaceId || undefined);
  };

  try {
    const settled = await Promise.allSettled(
      Array.from({ length: total }, (_, index) => runOneVariation(index))
    );

    const successNodeIds = settled
      .filter((outcome): outcome is PromiseFulfilledResult<string | null> => outcome.status === 'fulfilled')
      .map(outcome => outcome.value)
      .filter((id): id is string => Boolean(id));

    const failures = settled.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
    );

    // Jump to the first variation so the sibling fan-out is visible in history.
    if (successNodeIds.length > 0) {
      store.setActiveNode(successNodeIds[0]);
    }

    // Only consume prompt/references/crop when every variation landed.
    if (successNodeIds.length === total) {
      prompt.value = '';
      store.clearReferenceImages();
      if (store.activeWorkspaceId === generationWorkspaceId) {
        activeCropData.value = null;
      }
    }

    if (failures.length > 0) {
      console.error(failures.map(failure => failure.reason));
      const lastReason = failures[failures.length - 1].reason;
      const reasonMessage = lastReason instanceof Error ? lastReason.message : String(lastReason ?? 'Unknown error');
      errorMsg.value = failures.length === total
        ? (reasonMessage || 'Generation failed')
        : `${successNodeIds.length}/${total} variations generated. Last error: ${reasonMessage}`;
    }
  } catch (e: any) {
    console.error(e);
    errorMsg.value = e.message || 'Generation failed';
  } finally {
    isGenerating.value = false;
    generationProgress.value = null;
  }
}

function triggerUpload() {
  fileInput.value?.click();
}

function onFileSelected(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;

  const reader = new FileReader();
  const sourceUri = getFileSourceUri(file);
  reader.onload = async (loadEvent) => {
    const base64 = loadEvent.target?.result as string;
    const imageSize = await getImageDimensionsFromDataUrl(base64);
    const thumbnail = await createThumbnailDataUrl(base64);

    store.addNode({
      parentId: store.activeNodeId,
      blobBase64: base64,
      prompt: 'Media Upload',
      model: 'Local',
      createdAt: Date.now(),
      sourceUri,
      modificationBox: null,
      referenceSnapshots: [],
      geminiResultBase64: null,
      generatedImageSize: imageSize,
      finalImageSize: imageSize,
      finalResultThumbnailBase64: thumbnail,
    });
  };
  reader.readAsDataURL(file);
}

function triggerRefUpload() {
  refFileInput.value?.click();
}

function onRefFileSelected(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;

  const reader = new FileReader();
  const sourceUri = getFileSourceUri(file);
  reader.onload = (loadEvent) => {
    const base64 = loadEvent.target?.result as string;
    if (store.referenceImages.length < 14) {
      store.addReferenceImage(createReferenceAsset(base64, 'upload', { sourceUri }));
    }
  };
  reader.readAsDataURL(file);
}

function rangeFillStyle(value: number, min: number, max: number): Record<string, string> {
  const ratio = (value - min) / Math.max(1e-6, max - min);
  return { '--range-fill': `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%` };
}

function isTypingTarget(target: EventTarget | null) {
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return false;
  return el.isContentEditable || !!el.closest('input, textarea, select, [contenteditable="true"]');
}

function canUseParentShortcut(target: EventTarget | null) {
  return props.isActive
    && !props.isShortcutSuspended
    && !isGenerating.value
    && !isTypingTarget(target)
    && activeLineageNodes.value.length > 1;
}

function handleGlobalKeyDown(e: KeyboardEvent) {
  const key = e.key.toLowerCase();
  const isSpace = e.code === 'Space' || e.key === ' ';
  const isArrowUp = e.key === 'ArrowUp';
  const isArrowDown = e.key === 'ArrowDown';
  const isArrowLeft = e.key === 'ArrowLeft';
  const isArrowRight = e.key === 'ArrowRight';
  const isUndo = (e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'z';
  const isBrushModeToggle = key === 'x';

  if (isUndo && isMaskEditorEnabled.value && !isTypingTarget(e.target)) {
    if (maskEditorState.value.canUndo) {
      e.preventDefault();
      undoMaskStroke();
    }
    return;
  }

  if (
    key === 'z'
    && !e.ctrlKey
    && !e.metaKey
    && !e.altKey
    && !e.repeat
    && props.isActive
    && !props.isShortcutSuspended
    && activeSidebarTab.value === 'mask'
    && !isTypingTarget(e.target)
  ) {
    e.preventDefault();
    isMaskViewEnabled.value = !isMaskViewEnabled.value;
    return;
  }

  if (
    isBrushModeToggle
    && !e.ctrlKey
    && !e.metaKey
    && !e.altKey
    && !e.repeat
    && props.isActive
    && !props.isShortcutSuspended
    && activeSidebarTab.value === 'mask'
    && !isTypingTarget(e.target)
  ) {
    e.preventDefault();
    maskBrushMode.value = maskBrushMode.value === 'hide' ? 'reveal' : 'hide';
    return;
  }

  if (
    key === 'p'
    && !e.ctrlKey
    && !e.metaKey
    && !e.altKey
    && !e.repeat
    && props.isActive
    && !props.isShortcutSuspended
    && !isTypingTarget(e.target)
  ) {
    e.preventDefault();
    setSidebarTab('prompt');
    return;
  }

  if (
    key === 'b'
    && !e.ctrlKey
    && !e.metaKey
    && !e.altKey
    && !e.repeat
    && props.isActive
    && !props.isShortcutSuspended
    && activeSidebarTab.value === 'mask'
    && isMaskEditorEnabled.value
    && !isTypingTarget(e.target)
  ) {
    e.preventDefault();
    isMaskBorderVisible.value = !isMaskBorderVisible.value;
    return;
  }

  if (
    key === 'l'
    && !e.ctrlKey
    && !e.metaKey
    && !e.altKey
    && !e.repeat
    && props.isActive
    && !props.isShortcutSuspended
    && !isTypingTarget(e.target)
    && canEditMasks.value
  ) {
    e.preventDefault();
    setSidebarTab('mask');
    return;
  }

  if (key === 'a') {
    if (!canUseParentShortcut(e.target)) return;
    e.preventDefault();
    isHoldingParentPreviewKey.value = true;
    if (!e.repeat && !suppressParentPreviewUntilKeyup.value) {
      startLineagePreview();
    }
    return;
  }

  if (isArrowUp || isArrowDown) {
    if (!canUseParentShortcut(e.target)) return;
    if (!isHoldingParentPreviewKey.value || suppressParentPreviewUntilKeyup.value) return;

    e.preventDefault();
    movePreviewVertical(isArrowUp ? -1 : 1);
    return;
  }

  if (isArrowLeft || isArrowRight) {
    if (!isHoldingParentPreviewKey.value || suppressParentPreviewUntilKeyup.value) return;
    if (!props.isActive || props.isShortcutSuspended || isGenerating.value || isTypingTarget(e.target)) return;

    e.preventDefault();
    movePreviewHorizontal(isArrowRight ? 1 : -1);
    return;
  }

  if (!isSpace) return;
  if (!canUseParentShortcut(e.target)) return;
  if (!isHoldingParentPreviewKey.value || !isShowingParentPreview.value || !previewLineageNode.value) return;

  e.preventDefault();
  const targetNode = previewLineageNode.value;
  if (!targetNode) return;
  suppressParentPreviewUntilKeyup.value = true;
  hideLineagePreview();
  resetTransientSelectionState();
  store.setActiveNode(targetNode.id);
}

function handleGlobalKeyUp(e: KeyboardEvent) {
  if (e.key.toLowerCase() !== 'a') return;
  resetParentPreviewState();
}

function handleWindowBlur() {
  resetParentPreviewState();
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeyDown);
  window.addEventListener('keyup', handleGlobalKeyUp);
  window.addEventListener('blur', handleWindowBlur);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeyDown);
  window.removeEventListener('keyup', handleGlobalKeyUp);
  window.removeEventListener('blur', handleWindowBlur);
});

watch(() => props.isActive, (isActive) => {
  if (!isActive) {
    resetParentPreviewState();
  }
});

watch(() => props.isShortcutSuspended, (isShortcutSuspended) => {
  if (isShortcutSuspended) {
    resetParentPreviewState();
  }
});

watch(canEditMasks, (nextValue) => {
  if (!nextValue) {
    activeSidebarTab.value = 'prompt';
    setMaskEditorEnabled(false);
  } else {
    syncSelectedMaskLayer();
  }
});

watch(() => selectedMaskLayerNodeId.value, () => {
  if (activeSidebarTab.value === 'mask') {
    syncMaskEditorEnabledFromSelection();
  }
});

watch(() => store.activeNodeId, () => {
  selectedMaskLayerNodeId.value = store.activeNodeId;
  isMaskEditorEnabled.value = false;
  isMaskViewEnabled.value = false;
  activeSidebarTab.value = 'prompt';
  resetTransientSelectionState();
  resetParentPreviewState();
  canvasView.value = { zoom: 1, zoomPercent: 100, canPan: false };
  maskEditorState.value = {
    canUndo: false,
    hasMask: false,
    isDirty: false,
    targetNodeId: null,
  };
});
</script>

<template>
  <main v-show="isActive" class="flex-1 relative bg-[#111] overflow-hidden flex flex-col">
    <div
      class="absolute top-4 left-1/2 -translate-x-1/2 z-50 bg-surface/80 backdrop-blur-md px-4 py-2 rounded-full border border-border flex items-center gap-4 text-sm shadow-xl tooltip-container">
      <template v-if="isShowingParentPreview && previewLineageNode">
        <span class="text-[11px] text-textMuted tracking-wide">
          {{ previewLineageLabel }}: <span class="text-textMain font-semibold">Up/Down</span> to navigate<template v-if="previewSiblingInfo">, <span class="text-textMain font-semibold">Left/Right</span> for variations</template>,
          release <span class="text-textMain font-semibold">A</span> to return,
          press <span class="text-textMain font-semibold">Space</span> to restore this version
        </span>
      </template>
      <template v-else>
        <button
          class="w-6 h-6 rounded-full border border-border text-textMuted hover:text-primary hover:border-primary transition-colors text-xs flex items-center justify-center"
          @click="zoomOutCanvas"
          :disabled="!activeImageNode">
          -
        </button>
        <span class="text-textMuted text-xs min-w-[72px] text-center">Zoom: {{ canvasView.zoomPercent }}%</span>
        <button
          class="w-6 h-6 rounded-full border border-border text-textMuted hover:text-primary hover:border-primary transition-colors text-xs flex items-center justify-center"
          @click="zoomInCanvas"
          :disabled="!activeImageNode">
          +
        </button>
        <button
          class="text-[11px] transition-colors"
          :class="canvasView.zoomPercent === 100 ? 'text-textMuted opacity-40 cursor-default pointer-events-none' : 'text-textMuted hover:text-primary opacity-100'"
          :disabled="canvasView.zoomPercent === 100"
          @click="resetCanvasView">
          Reset
        </button>
        <div class="w-px h-4 bg-border"></div>
        <span
          class="text-[11px] transition-colors"
          :class="canvasView.canPan ? 'text-textMuted opacity-100' : 'text-textMuted opacity-40'">
          Ctrl+drag to pan
        </span>
        <button
          class="hover:text-primary transition-colors flex items-center gap-1 text-xs"
          :class="{ 'text-primary': useSearchGrounding }"
          @click="useSearchGrounding = !useSearchGrounding"
          title="Enable Google Search Grounding to let the AI fetch realtime data for prompt accuracy.">
          <Search :size="12" /> Search Grounding
          <Info :size="10" class="opacity-50 inline-block" />
        </button>
      </template>
    </div>

    <div class="flex-1 flex overflow-hidden p-8 items-center justify-center">
      <template v-if="activeImageNode">
        <div class="relative w-full h-full">
          <Transition name="fade">
            <div
              v-if="isLayerStackLoading"
              class="absolute inset-0 z-40 flex items-center justify-center bg-background/70 backdrop-blur-sm rounded-xl pointer-events-none">
              <div class="flex flex-col items-center gap-3">
                <Loader2 :size="36" class="animate-spin text-primary" />
                <p class="text-xs text-textMuted">Loading layers...</p>
              </div>
            </div>
          </Transition>
          <div
            v-if="isShowingLineageTimeline"
            class="absolute bottom-6 left-1/2 -translate-x-1/2 z-30 w-[min(880px,calc(100%-5rem))] rounded-2xl border border-border bg-surface/85 backdrop-blur-md shadow-xl p-3">
            <div
              ref="treePanelRef"
              class="flex max-h-[36vh] flex-col gap-2 overflow-y-auto pr-1 gv-filmstrip-scroll">
              <div
                v-for="(row, rowIndex) in previewRows"
                :key="rowIndex"
                class="flex items-center gap-1.5">
                <span class="w-5 shrink-0 text-right text-[9px] tabular-nums text-textMuted/50">{{ rowIndex + 1 }}</span>
                <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5 gv-filmstrip-scroll">
                  <button
                    v-for="tileId in row.ids"
                    :key="tileId"
                    :data-step-id="tileId"
                    class="shrink-0 rounded-lg border p-0.5 transition-all duration-150 ease-out"
                    :class="tileId === row.selectedId
                      ? 'border-primary bg-primary/10 shadow-[0_0_14px_rgba(250,204,21,0.28)]'
                      : tileId === activeImageNode?.id
                        ? 'border-green-400/50 bg-white/5'
                        : row.isChildRow
                          ? 'border-border/60 bg-background/30 opacity-70 hover:opacity-100 hover:border-primary/40'
                          : 'border-border bg-background/40 hover:border-primary/40 hover:bg-white/5'"
                    @mouseenter="isHoldingParentPreviewKey ? selectPreviewTile(tileId) : null">
                    <img
                      v-if="tilePreview(tileId)"
                      :src="tilePreview(tileId)"
                      class="h-12 w-[74px] rounded-md object-cover"
                      draggable="false" />
                    <div v-else class="h-12 w-[74px] rounded-md bg-black"></div>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <CanvasSelection
            :key="activeImageNode.id"
            ref="canvasRef"
            :imageSrc="displayedCanvasImageSrc"
            :preview-src="isShowingParentPreview && previewLineageNode && previewLineageNode.id !== activeImageNode?.id ? previewLineageImageSrc : null"
            :overlay-src="!isShowingParentPreview && !isMaskEditorEnabled && isDensityOverlayEnabled ? densityOverlaySrc : null"
            :overlay-opacity="densityOverlayOpacity"
            :targetRatio="isAutoRatio ? 'auto' : aspectRatio"
            :availableRatios="supportedAspectRatios"
            :has-explicit-primary-reference="hasExplicitPrimaryReference"
            :can-add-secondary-reference="canAddSecondaryReference"
            :live-layers="editableMaskLayers"
            :live-document-width="branchLayerStack?.documentWidth || null"
            :live-document-height="branchLayerStack?.documentHeight || null"
            :mask-edit-enabled="isMaskEditorEnabled"
            :mask-target-node-id="selectedMaskLayerNodeId"
            :mask-brush-radius="maskBrushRadius"
            :mask-brush-hardness="maskBrushHardness"
            :mask-brush-mode="maskBrushMode"
            :mask-view-enabled="isMaskViewEnabled"
            :mask-border-visible="isMaskBorderVisible"
            @cropped="handleCrop"
            @mask-updated="handleMaskUpdated"
            @mask-state-change="handleMaskStateChange"
            @update:ratio="r => aspectRatio = r"
            @update:selection-px="handleSelectionPx"
            @update:view="handleCanvasView"
            @update:brush-radius="r => maskBrushRadius = r"
            @update:brush-hardness="h => maskBrushHardness = h" />

          <div
            v-show="!isMaskEditorEnabled"
            class="absolute bottom-4 right-4 z-30 rounded-2xl border border-border bg-surface/88 backdrop-blur-md shadow-xl p-3 flex flex-col gap-3 transition-all"
            :class="isDensityPanelCollapsed ? 'w-auto min-w-[180px]' : 'w-[250px]'">
            <div class="flex items-center justify-between gap-3">
              <div>
                <p class="text-[11px] uppercase tracking-[0.2em] text-textMuted">Pixel Density</p>
                <p v-if="!isDensityPanelCollapsed" class="text-[11px] text-textMuted/80 mt-1">Generated size divided by covered layer area.</p>
              </div>
              <div class="flex items-center gap-2">
                <button
                  class="shrink-0 px-2.5 py-1 rounded-full border text-[11px] transition-colors"
                  :class="isDensityOverlayEnabled
                    ? 'border-primary bg-primary text-[#000] font-semibold'
                    : 'border-border text-textMuted hover:border-primary hover:text-primary'"
                  @click="isDensityOverlayEnabled = !isDensityOverlayEnabled">
                  {{ isDensityOverlayEnabled ? 'On' : 'Off' }}
                </button>
                <button
                  class="w-7 h-7 rounded-full border border-border text-textMuted hover:text-primary hover:border-primary transition-colors flex items-center justify-center"
                  :title="isDensityPanelCollapsed ? 'Open density panel' : 'Hide density panel'"
                  @click="isDensityPanelCollapsed = !isDensityPanelCollapsed">
                  <ChevronUp v-if="isDensityPanelCollapsed" :size="14" />
                  <ChevronDown v-else :size="14" />
                </button>
              </div>
            </div>

            <div v-if="!isDensityPanelCollapsed" class="rounded-xl border border-white/8 bg-background/50 p-2.5 flex flex-col gap-3">
              <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between text-[11px] text-textMuted">
                  <span>Overlay Opacity</span>
                  <span>{{ formatOpacity(densityOverlayOpacity) }}</span>
                </div>
                <input
                  v-model.number="densityOverlayOpacity"
                  type="range"
                  min="0.2"
                  max="0.95"
                  step="0.05"
                  class="w-full accent-yellow-400 disabled:opacity-40"
                  :disabled="!isDensityOverlayEnabled" />
              </div>

              <div class="flex items-center justify-between text-[11px] text-textMuted">
                <span>Visible Range</span>
                <span>{{ densitySummary ? `${formatDensity(densitySummary.minDensity)} to ${formatDensity(densitySummary.maxDensity)}` : 'Calculating...' }}</span>
              </div>
              <div
                class="h-2 rounded-full border border-white/10"
                style="background: linear-gradient(90deg, rgb(239,68,68) 0%, rgb(249,115,22) 38%, rgb(250,204,21) 52%, rgb(74,222,128) 100%);">
              </div>
              <div class="flex items-center justify-between text-[11px]">
                <span class="text-red-300/90">&lt; 1x</span>
                <span class="text-yellow-200/90">1x</span>
                <span class="text-green-300/90">&gt; 1x</span>
              </div>
            </div>
          </div>
        </div>
      </template>
      <template v-else-if="!isGenerating">
        <div
          data-tour="import"
          class="w-full h-full border border-dashed border-border hover:border-primary transition-colors cursor-pointer rounded-xl flex items-center justify-center text-textMuted flex-col gap-2 relative"
          @click="triggerUpload">
          <ImageIcon :size="48" class="opacity-20" />
          <p class="text-sm">No project loaded. Click to browse or drop media.</p>
          <input type="file" ref="fileInput" class="hidden" accept="image/*" @change="onFileSelected" />
        </div>
      </template>
      <template v-else>
        <div class="flex flex-col items-center gap-4">
          <Loader2 :size="48" class="animate-spin text-primary opacity-80" />
          <p class="text-sm text-primary animate-pulse font-medium">Nano Banana generating...</p>
        </div>
      </template>
    </div>
  </main>

  <aside v-show="isActive" class="w-80 bg-surface border-l border-border flex flex-col relative">
    <div
      v-if="errorMsg"
      class="absolute top-0 left-0 w-full bg-red-900/40 text-red-200 text-xs p-2 z-50 break-words border-b border-red-500/50">
      {{ errorMsg }}
      <button
        @click="errorMsg = ''"
        class="float-right font-bold ml-2 cursor-pointer text-red-100 hover:text-white">&times;</button>
    </div>

    <div class="px-4 pt-4 border-b border-border bg-background/35">
      <div
        role="tablist"
        aria-label="Generation sidebar sections"
        class="flex items-end gap-1.5">
        <button
          role="tab"
          :aria-selected="activeSidebarTab === 'prompt'"
          class="rounded-t-xl border border-b-0 px-4 py-2.5 text-sm font-medium transition-colors flex items-center justify-center gap-2 -mb-px"
          :class="activeSidebarTab === 'prompt'
            ? 'bg-surface border-border text-textMain shadow-[0_-1px_0_rgba(250,204,21,0.22)_inset]'
            : 'border-transparent text-textMuted hover:text-primary hover:bg-surfaceHover/40'"
          @click="setSidebarTab('prompt')"
          title="Prompt Engine (P)">
          <Type :size="15" :class="activeSidebarTab === 'prompt' ? 'text-primary' : ''" />
          Prompt Engine
          <kbd class="px-1.5 py-0.5 rounded bg-background/60 border border-border/50 text-[10px] text-textMuted font-normal">P</kbd>
        </button>
        <button
          role="tab"
          :aria-selected="activeSidebarTab === 'mask'"
          class="rounded-t-xl border border-b-0 px-4 py-2.5 text-sm font-medium transition-colors flex items-center justify-center gap-2 -mb-px disabled:opacity-40 disabled:cursor-not-allowed"
          :class="activeSidebarTab === 'mask'
            ? 'bg-surface border-border text-textMain shadow-[0_-1px_0_rgba(250,204,21,0.22)_inset]'
            : 'border-transparent text-textMuted hover:text-primary hover:bg-surfaceHover/40'"
          :disabled="!canEditMasks"
          @click="setSidebarTab('mask')"
          title="Layer Mask (L)">
          <Brush :size="15" :class="activeSidebarTab === 'mask' ? 'text-primary' : ''" />
          Layer Mask
          <kbd class="px-1.5 py-0.5 rounded bg-background/60 border border-border/50 text-[10px] text-textMuted font-normal">L</kbd>
        </button>
      </div>
    </div>

    <div class="p-4 flex flex-col gap-4 flex-1 overflow-y-auto">
      <div v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2">
        <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Models</label>
        <select
          v-model="model"
          class="bg-background border border-border rounded p-2 text-sm focus:outline-none focus:border-primary">
          <option value="gemini-3-pro-image-preview">Nano Banana Pro (3.0 Pro)</option>
          <option value="gemini-3.1-flash-image-preview">Nano Banana 2 (3.1 Flash)</option>
        </select>
      </div>

      <div v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2">
        <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Aspect Ratio</label>
        <div class="grid grid-cols-5 gap-1">
          <button
            @click="isAutoRatio = !isAutoRatio"
            class="col-span-2 bg-background border border-border rounded py-1 text-xs transition-colors"
            :class="{ 'border-primary text-[#000] bg-primary font-bold': isAutoRatio }">Auto Snap</button>
          <template v-for="r in supportedAspectRatios" :key="r">
            <button
              @click="aspectRatio = r; isAutoRatio = false"
              class="bg-background border border-border rounded py-1 text-[10px] transition-colors leading-tight"
              :class="{ 'border-primary text-primary': aspectRatio === r && !isAutoRatio, 'text-primary/40': aspectRatio === r && isAutoRatio }">{{ r }}</button>
          </template>
        </div>
      </div>

      <div v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2">
        <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Resolution</label>
        <div class="grid grid-cols-5 gap-1">
          <button
            @click="isAutoResolution = true"
            class="col-span-1 bg-background border border-border rounded py-1 text-xs transition-colors"
            :class="{ 'border-primary text-[#000] bg-primary font-bold': isAutoResolution }">Auto</button>
          <button
            v-for="step in RESOLUTION_STEPS"
            :key="step.value"
            @click="resolution = step.value; isAutoResolution = false"
            class="bg-background border border-border rounded py-1 text-xs transition-colors"
            :class="{ 'border-primary text-primary': displayedResolution === step.value && !isAutoResolution, 'text-primary/40': displayedResolution === step.value && isAutoResolution }">{{ step.label }}</button>
        </div>
      </div>

      <div v-show="activeSidebarTab === 'prompt' && model === 'gemini-3.1-flash-image-preview'" class="flex flex-col gap-2">
        <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Thinking Level</label>
        <div class="grid grid-cols-2 gap-1">
          <button
            @click="thinkingLevel = 'Minimal'"
            class="bg-background border border-border rounded py-1 text-xs transition-colors"
            :class="{ 'border-primary text-[#000] bg-primary font-bold': thinkingLevel === 'Minimal' }">Minimal</button>
          <button
            @click="thinkingLevel = 'High'"
            class="bg-background border border-border rounded py-1 text-xs transition-colors"
            :class="{ 'border-primary text-[#000] bg-primary font-bold': thinkingLevel === 'High' }">High</button>
        </div>
      </div>

      <div data-tour="references" v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Reference Limits ({{ store.referenceImages.length }}/14)</label>
          <button
            @click="triggerRefUpload"
            class="text-xs bg-surfaceHover hover:bg-primary/20 hover:text-primary transition-colors px-2 py-1 rounded border border-border flex items-center gap-1"
            title="Upload Reference Image">
            <Upload :size="12" /> Add
          </button>
          <input type="file" ref="refFileInput" class="hidden" accept="image/*" @change="onRefFileSelected" />
        </div>
        <div class="flex flex-col gap-3">
          <div
            class="relative rounded-xl border p-2 transition-colors"
            :class="isPrimaryReferenceFullImageFallback
              ? 'border-orange-400/70 bg-orange-400/10'
              : displayedPrimaryReference
                ? 'border-yellow-400/70 bg-yellow-400/10'
                : 'border-yellow-400/40 bg-background/40'">
            <div class="flex items-center justify-between mb-2">
              <div
                class="flex items-center gap-2"
                :class="isPrimaryReferenceFullImageFallback ? 'text-orange-300' : 'text-yellow-300'">
                <Star :size="12" class="fill-current" />
                <span class="text-[11px] font-semibold uppercase tracking-[0.2em]">
                  Ref 1 {{ isPrimaryReferenceImplicit ? 'Auto' : 'Primary' }}
                </span>
              </div>
              <button
                v-if="primaryReference"
                @click="removePrimaryReference"
                class="bg-surface hover:bg-red-500/20 text-red-500 rounded-full p-1 transition-colors">
                <X :size="12" />
              </button>
            </div>

            <div
              class="rounded-lg border border-dashed overflow-hidden"
              :class="isPrimaryReferenceFullImageFallback
                ? 'border-orange-300/50 bg-black'
                : displayedPrimaryReference
                  ? 'border-yellow-300/40 bg-black'
                  : 'border-yellow-300/30 bg-background/60'">
              <div v-if="displayedPrimaryReference" class="h-24 flex items-center justify-center">
                <img
                  :src="displayedPrimaryReference.dataUrl"
                  :title="displayedPrimaryReference.sourceUri || displayedPrimaryReference.kind"
                  class="w-full h-full object-contain opacity-90" />
              </div>
              <div
                v-else
                class="h-24 flex items-center justify-center text-center px-4 text-xs text-textMuted/70">
                Draw the modification zone on the canvas to set Reference 1.
              </div>
            </div>
            <p
              class="mt-2 text-[11px]"
              :class="isPrimaryReferenceFullImageFallback ? 'text-orange-100/90' : 'text-yellow-100/80'">
              <template v-if="isPrimaryReferenceImplicit">
                Using the full active image automatically because no explicit Ref 1 was provided yet.
              </template>
              <template v-else>
                This slot is the main region to modify and is used first during generation.
              </template>
            </p>
          </div>

          <div v-if="secondaryReferences.length > 0" class="flex gap-2 overflow-x-auto pb-2">
            <div
              v-for="(img, idx) in secondaryReferences"
              :key="img.id"
              class="relative shrink-0 w-16 h-16 rounded border border-border group">
              <img :src="img.dataUrl" :title="img.sourceUri || img.kind" class="w-full h-full object-cover rounded opacity-80" />
              <button
                @click="store.removeReferenceImage(idx + 1)"
                class="absolute -top-2 -right-2 bg-surface hover:bg-red-500/20 text-red-500 rounded-full p-1 opacity-0 group-hover:opacity-100 transition-opacity">
                <X :size="12" />
              </button>
            </div>
          </div>
          <div
            v-else
            class="text-xs text-textMuted/50 italic border border-dashed border-border rounded p-4 text-center">
            Additional references are optional.
          </div>
        </div>
      </div>

      <div data-tour="mask-brush" v-show="activeSidebarTab === 'mask'" class="mt-4 flex-1 min-h-0 overflow-y-auto pr-1 flex flex-col gap-4">

        <div class="flex items-center justify-between gap-2">
          <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Layer Mask</label>
          <span
            class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px]"
            :class="maskEditorState.isDirty
              ? 'border-primary/40 bg-primary/10 text-primary'
              : maskEditorState.hasMask && isMaskEditorEnabled
                ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300'
                : isMaskEditorEnabled
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border text-textMuted/60'">
            <span
              v-if="maskEditorState.isDirty"
              class="w-1.5 h-1.5 rounded-full bg-primary animate-pulse"></span>
            <span
              v-else-if="maskEditorState.hasMask && isMaskEditorEnabled"
              class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
            <span
              v-else-if="isMaskEditorEnabled"
              class="w-1.5 h-1.5 rounded-full bg-primary"></span>
            {{ maskEditorState.isDirty
              ? 'Unsaved'
              : maskEditorState.hasMask && isMaskEditorEnabled
                ? 'Saved'
                : isMaskEditorEnabled
                  ? 'Ready'
                  : 'Idle' }}
          </span>
        </div>

        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between">
            <span class="text-[10px] uppercase tracking-[0.16em] text-textMuted">Layer</span>
            <span class="text-[10px] text-textMuted/70 tabular-nums">
              {{ branchLayerStack ? `${branchLayerStack.layers.length} in branch` : '0 in branch' }}
            </span>
          </div>
          <div class="relative">
            <select
              v-model="selectedMaskLayerNodeId"
              :disabled="!canEditMasks"
              class="w-full appearance-none bg-background border border-border rounded-lg pl-3 pr-8 py-2 text-sm text-textMain focus:outline-none focus:border-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
              <option v-if="!availableMaskLayers.length" :value="null">No layer available</option>
              <option
                v-for="layer in availableMaskLayers"
                :key="layer.nodeId"
                :value="layer.nodeId">
                {{ formatMaskLayerOption(layer) }}
              </option>
            </select>
            <ChevronDown :size="14" class="absolute right-2.5 top-1/2 -translate-y-1/2 text-textMuted pointer-events-none" />
          </div>
          <p class="text-[11px] leading-snug text-textMuted/80">{{ selectedMaskLayerLabel }}</p>
        </div>

        <div class="flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <span class="text-[10px] uppercase tracking-[0.16em] text-textMuted">Brush</span>
            <kbd class="px-1 py-0.5 rounded bg-background/60 border border-border/50 text-[9px] text-textMuted">X</kbd>
          </div>

          <div class="inline-flex rounded-xl border border-border p-1">
            <button
              class="flex-1 px-3 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
              :class="maskBrushMode === 'hide'
                ? 'bg-primary/10 text-primary'
                : 'text-textMuted hover:text-textMain'"
              :style="maskBrushMode === 'hide' ? 'box-shadow: inset 0 0 0 1px rgba(250,204,21,0.55);' : ''"
              title="Paint hides this layer (black mask)"
              :disabled="!isMaskEditorEnabled"
              @click="maskBrushMode = 'hide'">
              <span class="w-2.5 h-2.5 rounded-[4px] bg-black border border-white/30"></span>
              Hide
            </button>
            <button
              class="flex-1 px-3 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
              :class="maskBrushMode === 'reveal'
                ? 'bg-primary/10 text-primary'
                : 'text-textMuted hover:text-textMain'"
              :style="maskBrushMode === 'reveal' ? 'box-shadow: inset 0 0 0 1px rgba(250,204,21,0.55);' : ''"
              title="Paint reveals this layer (white mask)"
              :disabled="!isMaskEditorEnabled"
              @click="maskBrushMode = 'reveal'">
              <span class="w-2.5 h-2.5 rounded-[4px] bg-white"></span>
              Reveal
            </button>
          </div>

          <div class="flex items-center gap-2.5">
            <span class="w-14 shrink-0 text-[10px] uppercase tracking-[0.14em] text-textMuted">Radius</span>
            <input
              v-model.number="maskBrushRadius"
              type="range"
              min="4"
              max="256"
              step="1"
              class="gv-mask-range flex-1"
              :style="rangeFillStyle(maskBrushRadius, 4, 256)"
              :disabled="!isMaskEditorEnabled" />
            <span class="w-11 text-right text-[11px] text-primary tabular-nums">{{ maskBrushRadius }} px</span>
          </div>

          <div class="flex items-center gap-2.5">
            <span class="w-14 shrink-0 text-[10px] uppercase tracking-[0.14em] text-textMuted">Hardness</span>
            <input
              v-model.number="maskBrushHardness"
              type="range"
              min="0"
              max="1"
              step="0.01"
              class="gv-mask-range flex-1"
              :style="rangeFillStyle(maskBrushHardness, 0, 1)"
              :disabled="!isMaskEditorEnabled" />
            <span class="w-11 text-right text-[11px] text-primary tabular-nums">{{ Math.round(maskBrushHardness * 100) }}%</span>
          </div>
        </div>

        <div class="h-px bg-border/60"></div>

        <div class="grid grid-cols-3 gap-2">
          <button
            class="px-2 py-2 rounded-xl border text-xs transition-colors flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
            :class="isMaskViewEnabled
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-border text-textMuted hover:border-primary hover:text-primary'"
            :disabled="!isMaskEditorEnabled"
            @click="isMaskViewEnabled = !isMaskViewEnabled">
            <Eye v-if="isMaskViewEnabled" :size="13" />
            <EyeOff v-else :size="13" />
            {{ isMaskViewEnabled ? 'Mask' : 'Live' }}
            <span class="rounded border border-current/30 px-1 py-0.5 text-[9px] leading-none">Z</span>
          </button>

          <button
            class="px-2 py-2 rounded-xl border text-xs transition-colors flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
            :class="maskEditorState.canUndo
              ? 'border-border text-textMuted hover:border-primary hover:text-primary'
              : 'border-border text-textMuted/60'"
            :disabled="!isMaskEditorEnabled || !maskEditorState.canUndo"
            title="Undo the last stroke (Ctrl+Z)"
            @click="undoMaskStroke">
            <Undo2 :size="13" />
            Undo
          </button>

          <button
            class="px-2 py-2 rounded-xl border text-xs transition-colors flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
            :class="isMaskEditorEnabled
              ? 'border-border text-textMuted hover:border-red-400/60 hover:text-red-300'
              : 'border-border text-textMuted/60'"
            :disabled="!isMaskEditorEnabled || !selectedMaskLayer"
            @click="resetSelectedMask">
            <RotateCcw :size="13" />
            Reset
          </button>
        </div>

        <label
          class="flex items-center gap-2 cursor-pointer select-none"
          :class="isMaskEditorEnabled ? 'opacity-100' : 'opacity-40 pointer-events-none'">
          <input
            type="checkbox"
            :checked="isMaskBorderVisible"
            @change="isMaskBorderVisible = !isMaskBorderVisible"
            :disabled="!isMaskEditorEnabled"
            class="accent-yellow-400 w-3.5 h-3.5 rounded" />
          <span class="text-[11px] text-textMuted">Show layer border in live view</span>
          <kbd class="ml-auto px-1 py-0.5 rounded bg-background/60 border border-border/50 text-[9px] text-textMuted">B</kbd>
        </label>

        <p class="text-[11px] text-textMuted/70 leading-snug -mt-1">
          Brush directly on the generation canvas. Ctrl+Z undoes a stroke, Ctrl+drag pans when zoomed.
        </p>
      </div>

      <div v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2 mt-4 flex-1">
        <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Prompt</label>
        <textarea
          data-tour="prompt"
          v-model="prompt"
          :disabled="isGenerating"
          class="flex-1 bg-background border border-border rounded p-3 text-sm resize-none focus:outline-none focus:border-primary transition-colors disabled:opacity-50"
          placeholder="Describe your vision..."></textarea>
      </div>
    </div>

    <div class="p-4 border-t border-border bg-background/50">
      <div class="flex items-center gap-2 mb-3">
        <span class="text-[11px] text-textMuted font-medium uppercase tracking-wider">Variations</span>
        <div class="flex gap-1 ml-auto">
          <button
            v-for="n in 4"
            :key="n"
            @click="variationCount = n"
            :disabled="isGenerating"
            class="px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            :class="variationCount === n
              ? 'border-primary text-primary bg-primary/10'
              : 'border-border text-textMuted hover:border-primary/50'">×{{ n }}</button>
        </div>
      </div>
      <button
        data-tour="generate"
        @click="onGenerate"
        :disabled="isGenerating"
        class="w-full bg-primary hover:bg-primaryHover text-[#000] font-semibold py-3 flex justify-center items-center gap-2 rounded shadow-[0_0_15px_rgba(250,204,21,0.2)] transition-all disabled:opacity-50 disabled:cursor-not-allowed">
        <Loader2 v-if="isGenerating" :size="20" class="animate-spin" />
        {{ generateButtonLabel }}
      </button>
    </div>
  </aside>
</template>

<style>
.gv-mask-range {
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

.gv-mask-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background: var(--color-primary);
  border: 2px solid var(--color-background);
  box-shadow: 0 0 0 1px rgba(250, 204, 21, 0.35), 0 2px 6px rgba(0, 0, 0, 0.5);
  transition: box-shadow 120ms ease-out;
}

.gv-mask-range:hover::-webkit-slider-thumb,
.gv-mask-range:focus-visible::-webkit-slider-thumb {
  box-shadow: 0 0 0 1px rgba(250, 204, 21, 0.6), 0 0 12px rgba(250, 204, 21, 0.35);
}

.gv-mask-range::-moz-range-thumb {
  width: 13px;
  height: 13px;
  border-radius: 999px;
  background: var(--color-primary);
  border: 2px solid var(--color-background);
  box-shadow: 0 0 0 1px rgba(250, 204, 21, 0.35), 0 2px 6px rgba(0, 0, 0, 0.5);
}

.gv-mask-range:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.gv-mask-range:focus-visible {
  outline: 1px solid rgba(250, 204, 21, 0.5);
  outline-offset: 3px;
}

.gv-filmstrip-scroll {
  scrollbar-width: none;
}

.gv-filmstrip-scroll::-webkit-scrollbar {
  display: none;
}

.fade-enter-active { transition: opacity 0.15s ease; }
.fade-leave-active { transition: opacity 0.25s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
