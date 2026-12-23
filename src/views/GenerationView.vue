<script setup lang="ts">
import { ref, nextTick, computed, watch, onMounted, onBeforeUnmount, shallowReactive } from 'vue';
import { Brush, ChevronDown, Eye, EyeOff, Grid3x3, Type, Search, Loader2, Info, RotateCcw, Undo2, Redo2, Scaling, SquareSplitHorizontal, X, Upload, Image as ImageIcon, Star, TriangleAlert } from 'lucide-vue-next';
import BranchPanel, { type BranchStep } from '../components/BranchPanel.vue';
import PromptLibrary from '../components/PromptLibrary.vue';
import ScaledImage from '../components/ScaledImage.vue';
import TitleMenu from '../components/TitleMenu.vue';
import CanvasSelection, {
  type CropConfirmAction,
  type CropData,
  type MaskEditableLayer,
  type MaskEditorState,
} from '../components/CanvasSelection.vue';
import { useAppStore } from '../stores/appStore';
import type { GenerationSettings, ImageDimensions, ImageNode, LayerMaskPayload, ModificationBox, ReferenceImageAsset } from '../stores/appStore';
import { DEFAULT_MODELS, isHighResolution, listImageModels, getThinkingLevels, supportsSearch, supportsTransparency, upscaleImage, upscaleRefusal, UPSCALE_MAX_PIXELS, UPSCALE_MODEL, UPSCALE_SIZES, findClosestRatio, generateImage, planReferences, compressReference, ASPECT_RATIO_VALUES, getSupportedAspectRatios, getSupportedResolutions } from '../services/geminiService';
import type { GenerationParams, ReferencePlan, AspectRatio, Resolution, GenerationModel, ThinkingLevel } from '../services/geminiService';
import { measureImage, resolveNodeFinalImageSize } from '../services/imageDimensions';
import { buildBranchLayerStack, buildNodeLineage, renderStack, type BranchLayerStack } from '../services/layerExport';
import { renderSmall, useLayerPreviews } from '../services/layerPreviews';
import { blobToDataUrl, putBlob, readBlob } from '../services/blobStore';
import { scaleImage, THUMBNAIL_MAX_SIDE, thumbnailOf } from '../services/scaledImages';
import { createFadeMask } from '../services/autoMask';
import { canvasToBlob, loadCachedImage } from '../services/layerRendering';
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
const SAVED_MODEL_KEY = 'gemini_image_model';

// Saved with its label, so a model known only from the API list can be shown before the list loads.
function readSavedModel(): typeof DEFAULT_MODELS[number] | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_MODEL_KEY) ?? 'null');
    return typeof saved?.id === 'string' && typeof saved.label === 'string' ? saved : null;
  } catch {
    return null;
  }
}

function offlineModels() {
  const saved = readSavedModel();
  return saved && !DEFAULT_MODELS.some(entry => entry.id === saved.id) ? [...DEFAULT_MODELS, saved] : DEFAULT_MODELS;
}

const models = ref(offlineModels());
const model = ref<GenerationModel>(readSavedModel()?.id ?? DEFAULT_MODELS[0].id);

// Only a choice made by the user is saved. A model missing from one refresh must not replace it.
function rememberModel() {
  const entry = models.value.find(candidate => candidate.id === model.value);
  if (entry) localStorage.setItem(SAVED_MODEL_KEY, JSON.stringify(entry));
}

function ensureListedModel() {
  if (!models.value.some(entry => entry.id === model.value)) model.value = models.value[0].id;
}
const thinkingLevels = computed(() => getThinkingLevels(model.value));
const loadingModels = ref(false);
const modelWarning = ref('');
const refreshModels = ref(0);

watch([() => store.apiKey.trim(), refreshModels], ([key], previous, onCleanup) => {
  modelWarning.value = '';
  if (key !== previous[0]) models.value = offlineModels();
  ensureListedModel();
  loadingModels.value = !!key;
  if (!key) return;
  let cancelled = false;
  const timer = setTimeout(async () => {
    try {
      const available = await listImageModels(key);
      if (cancelled) return;
      if (available.length) models.value = available;
      else modelWarning.value = 'No image models found. Keeping the current list.';
    } catch {
      if (!cancelled) modelWarning.value = 'Could not refresh models. Check your API key and connection.';
    } finally {
      if (!cancelled) {
        loadingModels.value = false;
        ensureListedModel();
      }
    }
  }, 500);
  onCleanup(() => { cancelled = true; clearTimeout(timer); });
}, { immediate: true });
const isAutoRatio = ref(true);
const aspectRatio = ref<AspectRatio>('16:9');
const resolution = ref<Resolution>('2K');
const isAutoResolution = ref(true);
const isTransparentBackground = ref(false);
const FADE_MIN = 5;
const FADE_MAX = 45;
// On by default. A new key, so a choice saved while the default was off does not keep it off.
const isAutoMaskEnabled = ref(localStorage.getItem('auto_mask_on') !== 'false');
const autoMaskFade = ref(clampIndex(Number(localStorage.getItem('auto_mask_fade')) || 20, FADE_MIN, FADE_MAX));
const autoMaskRatio = computed(() => isAutoMaskEnabled.value ? autoMaskFade.value / 100 : 0);
watch([isAutoMaskEnabled, autoMaskFade], ([enabled, fade]) => {
  localStorage.setItem('auto_mask_on', String(enabled));
  localStorage.setItem('auto_mask_fade', String(fade));
});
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
  { label: '8K', value: '8K', px: 8192 },
];

const branchLayerStack = ref<BranchLayerStack | null>(null);
const previews = useLayerPreviews(() => store.activeNodeId);
const activeSidebarTab = ref<'prompt' | 'mask'>('prompt');
const SIDEBAR_TABS = [
  { id: 'prompt', label: 'Prompt Engine', shortcut: 'P', icon: Type },
  { id: 'mask', label: 'Layer Mask', shortcut: 'L', icon: Brush },
] as const;
const isMaskEditorEnabled = ref(false);
const selectedMaskLayerNodeId = ref<string | null>(null);
const maskBrushMode = ref<'hide' | 'reveal'>('hide');
const maskBrushRadius = ref(56);
const maskBrushHardness = ref(0.72);
const isMaskViewEnabled = ref(false);
const isMaskBorderVisible = ref(false);
const maskEditorState = ref<MaskEditorState>({
  canUndo: false,
  canRedo: false,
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
const canvasSrc = computed(() => {
  const node = activeImageNode.value;
  if (!node) return '';
  return previews.cache.get(node.id)?.url || getNodePreviewImage(node);
});
async function currentStack() {
  return buildBranchLayerStack(store.nodes, store.activeNodeId, workspaceName.value);
}
async function cropSource() {
  const stack = await currentStack();
  const [first] = stack.layers;
  if (stack.layers.length === 1 && !first.layerMask) return loadCachedImage(first.sourceDataUrl);
  return renderStack(stack);
}
const primaryReference = computed(() => store.referenceImages[0] || null);
const secondaryReferences = computed(() => store.referenceImages.slice(1));
const hasExplicitPrimaryReference = computed(() => !!primaryReference.value);
const canAddSecondaryReference = computed(() => store.referenceImages.length < 14);
// Without a chosen reference, the whole active image is sent. It is drawn from the branch when needed.
const implicitPrimaryReference = computed<ReferenceImageAsset | null>(() => {
  const node = activeImageNode.value;
  return node && createReferenceAsset('', 'implicit-node', { sourceUri: node.sourceUri ?? null, sourceNodeId: node.id });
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

const branchSteps = computed<BranchStep[]>(() => {
  const path = [...previewPathNodes.value];
  const here = path.length - 1;
  // Keep the steps below listed, so the list stays still while the selection moves up and down.
  for (let next = path[here] && nextStep(path[here]); next; next = nextStep(next)) path.push(next);
  return path.map((node, index) => ({
    tiles: siblingsOfParent(node.parentId ?? null),
    selected: node,
    place: index < here ? 'before' : index === here ? 'here' : 'after',
  }));
});

const previewLineageImageSrc = computed(() => {
  const previewNode = previewLineageNode.value;
  if (!previewNode) return null;

  return getSharpestPreview(previewNode);
});
// Every image generated below a node, at any depth.
const subImageCounts = computed(() => {
  const counts = new Map<string, number>();
  const count = (id: string): number => {
    let total = counts.get(id);
    if (total === undefined) {
      total = siblingsOfParent(id).reduce((sum, child) => sum + 1 + count(child.id), 0);
      counts.set(id, total);
    }
    return total;
  };
  for (const node of store.nodes) count(node.id);
  return counts;
});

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
// Read from the reference itself: a reload, a restart or a visit to Layer Mask must not separate them.
const activeCropData = computed(() => {
  const reference = primaryReference.value;
  if (reference?.kind !== 'crop' || !reference.crop) return null;
  // All versions of a photo share its coordinates, so the zone stays valid across the branch.
  const root = buildNodeLineage(store.nodes, reference.sourceNodeId)[0];
  return root && root.id === activeLineageNodes.value[0]?.id ? reference.crop : null;
});
const canvasView = ref({ zoom: 1, zoomPercent: 100, canPan: false });

const canvasRef = ref<any>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const refFileInput = ref<HTMLInputElement | null>(null);
const promptInput = ref<HTMLTextAreaElement | null>(null);
const activeImageFinalSize = ref<ImageDimensions | null>(null);
const isDensityOverlayEnabled = ref(false);
const densityOverlaySrc = ref<string | null>(null);
const densitySummary = ref<Awaited<ReturnType<typeof buildPixelDensitySummary>> | null>(null);
const densityOverlayOpacity = ref(0.7);
const isDensityOptionsOpen = ref(false);

const COMPARE_CHOICES = [['previous', 'The step before'], ['original', 'The original image']] as const;
const isCompareEnabled = ref(false);
const compareWith = ref<typeof COMPARE_CHOICES[number][0]>('previous');
const compareNode = computed(() => {
  const path = activeLineageNodes.value;
  if (!isCompareEnabled.value || isMaskEditorEnabled.value || path.length < 2) return null;
  return compareWith.value === 'original' ? path[0] : path[path.length - 2];
});
const documentSize = computed(() => ({
  width: branchLayerStack.value?.documentWidth ?? 0,
  height: branchLayerStack.value?.documentHeight ?? 0,
}));
const isTransparentDocument = computed(() => !!nodesById.value.get(branchLayerStack.value?.layers[0]?.nodeId ?? '')?.isTransparent);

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

  // A full-frame result is displayed over the whole document, whatever size the active node was generated at.
  const stack = branchLayerStack.value;
  if (stack && stack.activeNodeId === store.activeNodeId) {
    return { width: stack.documentWidth, height: stack.documentHeight };
  }

  return activeImageFinalSize.value;
});

// Auto Snap used to run only while drawing a zone, so a full-image generation kept the last ratio or 16:9.
watch([workAreaSize, isAutoRatio, supportedAspectRatios], ([area, auto, ratios]) => {
  if (auto && area) aspectRatio.value = findClosestRatio(area.width, area.height, ratios);
}, { immediate: true });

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

function redoMaskStroke() {
  canvasRef.value?.redoMaskStroke?.();
}

function resetSelectedMask() {
  canvasRef.value?.resetMaskStroke?.();
}

defineExpose({ setSidebarTab, canvasSrc, branchLayerStack })

function getSharpestPreview(node: ImageNode) {
  return previews.cache.get(node.id)?.url || getNodePreviewImage(node);
}

function getNodePreviewImage(node: ImageNode) {
  return node.finalResultThumbnailBase64 || previews.cache.get(node.id)?.url || '';
}

const nodesById = computed(() => new Map(store.nodes.map(node => [node.id, node])));
function clampIndex(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function removePrimaryReference() {
  if (!primaryReference.value) return;
  store.removeReferenceImage(0);
  selectionNaturalW.value = 0;
  selectionNaturalH.value = 0;
}

// Going down returns to the version last visited, not always to the first variation.
const lastVisitedChild = shallowReactive(new Map<string, string>());
function rememberPath(path: ImageNode[]) {
  for (const node of path) if (node.parentId) lastVisitedChild.set(node.parentId, node.id);
}
watch(activeLineageNodes, rememberPath, { immediate: true });
watch(previewPathNodes, rememberPath);

function nextStep(node: ImageNode): ImageNode | undefined {
  const children = siblingsOfParent(node.id);
  return children.find(child => child.id === lastVisitedChild.get(node.id)) ?? children[0];
}

function startLineagePreview() {
  const path = activeLineageNodes.value;
  if (path.length === 0) return;
  // Open one step up from the current node. The original has no step above, so open the next one down.
  const target = path.length > 1 ? path[path.length - 2] : nextStep(path[0]) ?? path[0];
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

  const next = nextStep(node);
  if (next) previewedNodeId.value = next.id;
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

function buildModificationBox(crop: ModificationBox | null) {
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

const displayedResolution = computed<Resolution>(() => {
  if (!isAutoResolution.value) return normalizeResolutionForModel(resolution.value, model.value);
  const area = workAreaSize.value;
  const longestSide = area ? Math.max(area.width, area.height) : 0;
  if (longestSide < 1) return normalizeResolutionForModel(resolution.value, model.value);
  return autoResolutionFromPx(longestSide, model.value);
});

watch(model, (nextModel) => {
  if (!thinkingLevels.value.includes(thinkingLevel.value)) thinkingLevel.value = 'Minimal';
  if (!supportsSearch(nextModel)) useSearchGrounding.value = false;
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

watch(() => store.activeWorkspaceId, previews.clear);
watch(activeLineageMaskVersion, async (_, __, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  if (!store.activeNodeId) {
    branchLayerStack.value = null;
    selectedMaskLayerNodeId.value = null;
    return;
  }
  try {
    const stack = await currentStack();
    if (stale) return;
    branchLayerStack.value = stack;
    syncSelectedMaskLayer();
    const stop = previews.render(stack);
    onCleanup(() => { stale = true; stop?.(); });
  } catch {
    if (!stale) errorMsg.value = 'Unable to load layers.';
  }
}, { immediate: true });

// Keep the fit-to-window preview visible during a wheel gesture. Refine only after it settles.
const detailSize = computed(() => canvasView.value.zoom > 3 ? 8192 : canvasView.value.zoom > 1.4 ? 4096 : 2048);
watch([branchLayerStack, detailSize, isMaskEditorEnabled], ([stack, limit, editing], _, onCleanup) => {
  previews.clearDetail();
  if (!stack || editing || limit === 2048 || Math.max(stack.documentWidth, stack.documentHeight) <= 2048) return;
  let stop: (() => void) | undefined;
  const timer = setTimeout(() => { stop = previews.render(stack, limit); }, 140);
  onCleanup(() => { clearTimeout(timer); stop?.(); });
});

// The other side of the comparison needs its own preview, and its own detail when zoomed.
watch([compareNode, detailSize, activeLineageMaskVersion], async ([node, limit], _, onCleanup) => {
  previews.clearDetail(previews.compareDetail);
  if (!node) return;
  let stale = false;
  const stops: ((() => void) | undefined)[] = [];
  onCleanup(() => { stale = true; for (const stop of stops) stop?.(); });
  const stack = await buildBranchLayerStack(store.nodes, node.id, workspaceName.value);
  if (stale) return;
  stops.push(previews.render(stack));
  if (limit > 2048 && Math.max(stack.documentWidth, stack.documentHeight) > 2048) {
    stops.push(previews.render(stack, limit, previews.compareDetail));
  }
});

watch(previewedNodeId, async (id, _, onCleanup) => {
  if (!id) return;
  let stale = false;
  let stop: (() => void) | undefined;
  onCleanup(() => { stale = true; stop?.(); });
  const stack = await buildBranchLayerStack(store.nodes, id, workspaceName.value);
  if (!stale && id === previewedNodeId.value) stop = previews.render(stack);
});

let _densityTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => [
    isDensityOverlayEnabled.value || isDensityOptionsOpen.value,
    store.activeNodeId,
    activeLineageNodes.value.map(n => n.id).join(':'),
  ],
  (_state, _previousState, onCleanup) => {
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
      if (_densityTimer !== null) { clearTimeout(_densityTimer); _densityTimer = null; }
    });

    if (!store.activeNodeId || (!isDensityOverlayEnabled.value && !isDensityOptionsOpen.value)) {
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
  const cropReference = createReferenceAsset(data.source, 'crop', {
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

  store.setPrimaryReferenceImage({ ...cropReference, crop: buildModificationBox(data) });
}

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms));
}

const preparationLabel = ref('');
const generateButtonLabel = computed(() => {
  if (!isGenerating.value) return 'Generate Art';
  if (preparationLabel.value) return preparationLabel.value;
  const progress = generationProgress.value;
  if (progress && progress.total > 1) {
    return `Generating\u2026 ${progress.done}/${progress.total}`;
  }
  return 'Generating...';
});

async function onGenerate() {
  if (!prompt.value || isGenerating.value) return;
  isGenerating.value = true;
  try {
    await generateVariations();
  } catch (error) {
    errorMsg.value = error instanceof Error ? error.message : 'Unable to prepare image.';
  } finally {
    isGenerating.value = false;
    preparationLabel.value = '';
  }
}

const reductionDialog = ref<HTMLDialogElement | null>(null);
const pendingReductions = ref<{ label: string; from: ImageDimensions; to: ImageDimensions }[]>([]);
const reductionResolution = ref<Resolution>('4K');

async function confirmReductions(plans: ReferencePlan[], target: Resolution): Promise<boolean> {
  pendingReductions.value = plans
    .map(({ from, to }, index) => ({ label: `Reference ${index + 1}`, from, to }))
    .filter(({ from, to }) => to.width < from.width || to.height < from.height);
  const dialog = reductionDialog.value;
  if (!pendingReductions.value.length || !dialog) return true;
  reductionResolution.value = target;
  await nextTick();
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    // Escape closes the dialog without a return value, which counts as a cancel.
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
  });
}

function currentSettings(): GenerationSettings {
  return {
    aspectRatio: isAutoRatio.value ? null : aspectRatio.value,
    resolution: isAutoResolution.value ? null : resolution.value,
    thinkingLevel: thinkingLevel.value,
    searchGrounding: useSearchGrounding.value,
    isTransparent: isTransparentBackground.value,
  };
}

interface Draft {
  prompt: string;
  model: GenerationModel;
  references: ReferenceImageAsset[];
  settings?: GenerationSettings | null;
}

function applyDraft(draft: Draft) {
  prompt.value = draft.prompt;
  store.clearReferenceImages();
  for (const reference of draft.references) store.addReferenceImage(reference);
  if (models.value.some(entry => entry.id === draft.model)) model.value = draft.model;
  // Images made before settings were stored keep the current ones.
  if (!draft.settings) return;
  const { aspectRatio: ratio, resolution: size } = draft.settings;
  isAutoRatio.value = !ratio;
  if (ratio) aspectRatio.value = ratio;
  isAutoResolution.value = !size;
  if (size) resolution.value = size;
  thinkingLevel.value = draft.settings.thinkingLevel;
  useSearchGrounding.value = draft.settings.searchGrounding;
  isTransparentBackground.value = !!draft.settings.isTransparent;
}

// Set between Retry and the next generation. Holds what Cancel puts back.
const retry = ref<{ workspaceId: string | null; nodeId: string; parentId: string | null; draft: Draft } | null>(null);
const isRetrying = computed(() => !!retry.value && nodesById.value.has(retry.value.nodeId));
const canRetry = computed(() => !!activeImageNode.value?.prompt.trim() && activeImageNode.value.model !== 'Local' && !activeImageNode.value.isUpscale);
watch(() => [store.activeWorkspaceId, store.activeNodeId], ([workspaceId, nodeId]) => {
  if (retry.value && (retry.value.workspaceId !== workspaceId || retry.value.parentId !== nodeId)) retry.value = null;
});

function retryReferences(node: ImageNode): ReferenceImageAsset[] {
  // The implicit reference is the parent itself: it comes back on its own once the parent is active.
  return (node.referenceSnapshots ?? []).filter(reference => reference.kind !== 'implicit-node' && reference.dataUrl)
    .map((reference, index) => ({
      ...reference,
      sourceNodeId: nodesById.value.has(reference.sourceNodeId ?? '') ? reference.sourceNodeId : node.parentId,
      // Older images keep their zone on the image only.
      crop: index === 0 && reference.kind === 'crop' ? reference.crop ?? node.modificationBox : null,
    }));
}

// Back to the moment before this image was generated: same parent, zone, references, prompt and settings.
async function startRetry(event: MouseEvent) {
  const node = activeImageNode.value;
  // The second click of a double-click would land on Cancel.
  if (!node || !canRetry.value || isGenerating.value || event.detail > 1) return;
  const references = retryReferences(node);
  const draft = { prompt: prompt.value, model: model.value, references: [...store.referenceImages], settings: currentSettings() };
  store.setActiveNode(node.parentId);
  applyDraft({ prompt: node.prompt, model: node.model, references, settings: node.settings });
  retry.value = { workspaceId: store.activeWorkspaceId, nodeId: node.id, parentId: node.parentId, draft };
  errorMsg.value = '';
  await nextTick();
  promptInput.value?.focus();
  promptInput.value?.setSelectionRange(node.prompt.length, node.prompt.length);
}

// Typed like a user would, so Ctrl+Z brings back the text it replaces.
function insertPrompt(text: string) {
  promptInput.value?.focus();
  promptInput.value?.select();
  if (!document.execCommand('insertText', false, text)) prompt.value = text;
}

function cancelRetry(event: MouseEvent) {
  if (!retry.value || isGenerating.value || event.detail > 1) return;
  const { nodeId, draft } = retry.value;
  retry.value = null;
  store.setActiveNode(nodeId);
  applyDraft(draft);
}

/** Stores an image from Google and adds it to the project it was asked from, with its thumbnail. */
async function addResult(result: Blob, fields: Partial<ImageNode> & Pick<ImageNode, 'parentId' | 'prompt' | 'model'>, workspaceId: string | null) {
  const generatedImageSize = await measureImage(result);
  const source = await putBlob(result);
  const node: ImageNode = {
    ...fields,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    // A zone is not flattened into a full copy of the document: the branch draws it.
    blobBase64: fields.modificationBox ? '' : source,
    geminiResultBase64: source,
    generatedImageSize,
    finalImageSize: fields.finalImageSize ?? generatedImageSize,
  };
  const others = store.workspaces.find(workspace => workspace.id === workspaceId)?.nodes ?? [];
  node.finalResultThumbnailBase64 = await buildBranchLayerStack([...others, node], node.id)
    .then(async branch => blobToDataUrl(await renderSmall(branch, THUMBNAIL_MAX_SIDE)))
    .catch(() => thumbnailOf(result));
  return store.addNode(node, workspaceId || undefined);
}

const upscaleMenu = ref<InstanceType<typeof TitleMenu> | null>(null);
async function upscale(size: Resolution) {
  if (isGenerating.value || !store.activeNodeId) return;
  upscaleMenu.value?.close();
  const { activeNodeId: parentId, activeWorkspaceId: workspaceId } = store;
  const isTransparent = isTransparentDocument.value;
  isGenerating.value = true;
  errorMsg.value = '';
  preparationLabel.value = `Upscaling to ${size}...`;
  try {
    const [plan] = await planReferences([await wholeImage(await currentStack())], UPSCALE_MAX_PIXELS);
    const source = plan.compress ? await compressReference(plan) : await blobToDataUrl(plan.source);
    const result = await readBlob(await upscaleImage(store.apiKey, source, size));
    await addResult(result, { parentId, prompt: `Upscaled to ${size}`, model: UPSCALE_MODEL, isUpscale: true, isTransparent }, workspaceId);
  } catch (error) {
    errorMsg.value = error instanceof Error ? error.message : 'Unable to upscale this image.';
  } finally {
    isGenerating.value = false;
    preparationLabel.value = '';
  }
}

/** The whole active image, as it is displayed. */
async function wholeImage(stack: BranchLayerStack): Promise<string | Blob> {
  const [first] = stack.layers;
  return stack.layers.length === 1 && !first.layerMask ? first.sourceDataUrl : canvasToBlob(await renderStack(stack));
}

async function generateVariations() {

  if (canvasRef.value?.hasActiveSelection) {
    await canvasRef.value.finalizeCrop();
    await nextTick();
  }

  const activeNode = activeImageNode.value;
  const stack = activeNode ? await currentStack() : null;
  if (activeNode !== activeImageNode.value) return;
  const isImplicit = !!stack && !store.referenceImages.length;
  const generationReferences = isImplicit
    ? [cloneReferenceAsset(implicitPrimaryReference.value!)]
    : store.referenceImages.map(reference => cloneReferenceAsset(reference));
  const sources = isImplicit ? [await wholeImage(stack)] : generationReferences.map(reference => reference.dataUrl);

  const safeAspectRatio = normalizeAspectRatioForModel(aspectRatio.value, model.value);
  let effectiveResolution = normalizeResolutionForModel(resolution.value, model.value);

  if (safeAspectRatio !== aspectRatio.value) {
    aspectRatio.value = safeAspectRatio;
  }

  if (effectiveResolution !== resolution.value) {
    resolution.value = effectiveResolution;
  }

  if (isAutoResolution.value && stack) {
    if (activeCropData.value) {
      const longestSide = Math.max(activeCropData.value.w, activeCropData.value.h);
      effectiveResolution = autoResolutionFromPx(longestSide, model.value);
    } else {
      effectiveResolution = autoResolutionFromPx(Math.max(stack.documentWidth, stack.documentHeight), model.value);
    }
  }

  const generationParams: GenerationParams = {
    apiKey: store.apiKey,
    prompt: prompt.value,
    model: model.value,
    aspectRatio: safeAspectRatio,
    resolution: effectiveResolution,
    useSearchGrounding: useSearchGrounding.value,
    thinkingLevel: thinkingLevels.value.length ? thinkingLevel.value : undefined,
    // A zone is blended into the image: a transparent background only makes sense for a whole one.
    isTransparent: isTransparentBackground.value && supportsTransparency(model.value) && !activeCropData.value,
  };

  const generationWorkspaceId = store.activeWorkspaceId;
  const generationParentId = store.activeNodeId;
  const generationCropData = activeCropData.value;
  const generationPrompt = prompt.value;
  const generationSettings = currentSettings();
  const generationMask = generationCropData && autoMaskRatio.value
    ? createFadeMask(generationCropData, generationCropData.originalWidth, generationCropData.originalHeight, autoMaskRatio.value)
    : null;

  const total = Math.max(1, variationCount.value);
  errorMsg.value = '';

  // Warn first, compress after approval, then reuse the copies for all variations.
  preparationLabel.value = 'Checking references...';
  const maxSide = ALL_RESOLUTION_STEPS.find(step => step.value === effectiveResolution)!.px;
  const plans = await planReferences(sources, maxSide ** 2);
  if (!await confirmReductions(plans, effectiveResolution)) return;
  const heavy = plans.filter(plan => plan.compress);
  const copies = new Map<ReferencePlan, string>();
  for (const plan of heavy) {
    preparationLabel.value = heavy.length > 1
      ? `Compressing images ${copies.size + 1}/${heavy.length}...`
      : 'Compressing image...';
    copies.set(plan, await compressReference(plan));
  }
  generationParams.referenceImages = await Promise.all(plans.map(plan => copies.get(plan) ?? blobToDataUrl(plan.source)));
  preparationLabel.value = '';
  generationProgress.value = { done: 0, total };

  // Runs one variation end-to-end and returns the created node id.
  const runOneVariation = async (index: number): Promise<string | null> => {
    // Stagger launches to stay friendly with API rate limits.
    if (index > 0) {
      await sleep(500 * index);
    }

    const result = await readBlob(await generateImage(generationParams));
    return addResult(result, {
      parentId: generationParentId,
      prompt: generationPrompt,
      model: generationParams.model,
      settings: generationSettings,
      modificationBox: buildModificationBox(generationCropData),
      layerMask: generationMask,
      referenceSnapshots: generationReferences,
      isTransparent: generationParams.isTransparent,
      finalImageSize: generationCropData && stack ? { width: stack.documentWidth, height: stack.documentHeight } : null,
    }, generationWorkspaceId);
  };

  try {
    const settled: PromiseSettledResult<string | null>[] = [];
    // Queue large uploads and inference requests. Never retry a billable request.
    const batchSize = isHighResolution(effectiveResolution) ? 1 : total;
    for (let start = 0; start < total; start += batchSize) {
      const batch = Array.from({ length: batchSize }, (_, index) => runOneVariation(index));
      settled.push(...await Promise.allSettled(batch));
      generationProgress.value = { done: settled.length, total };
    }

    const successNodeIds = settled
      .filter((outcome): outcome is PromiseFulfilledResult<string | null> => outcome.status === 'fulfilled')
      .map(outcome => outcome.value)
      .filter((id): id is string => Boolean(id));

    const failures = settled.filter(
      (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected'
    );

    // Jump to the first variation so the sibling fan-out is visible in history.
    if (successNodeIds.length > 0 && store.activeWorkspaceId === generationWorkspaceId) {
      store.setActiveNode(successNodeIds[0]);
    }

    // Only consume prompt/references/crop when every variation landed.
    if (successNodeIds.length === total) {
      prompt.value = '';
      if (store.activeWorkspaceId === generationWorkspaceId) {
        store.clearReferenceImages();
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
    generationProgress.value = null;
  }
}

function triggerUpload() {
  fileInput.value?.click();
}

// The browser sends no change event when the same file is picked again, so the input must forget it.
function takeFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  return file;
}

async function onFileSelected(e: Event) {
  const file = takeFile(e);
  if (!file) return;

  try {
    // Snapshot the file so renaming or overwriting it cannot affect this workspace.
    const original = new Blob([await file.arrayBuffer()], { type: file.type });
    const { blob: thumbnail, width, height } = await scaleImage(original);
    store.addNode({
      parentId: store.activeNodeId,
      blobBase64: await putBlob(original),
      prompt: 'Media Upload',
      model: 'Local',
      createdAt: Date.now(),
      sourceUri: getFileSourceUri(file),
      modificationBox: null,
      referenceSnapshots: [],
      geminiResultBase64: null,
      generatedImageSize: { width, height },
      finalImageSize: { width, height },
      finalResultThumbnailBase64: await blobToDataUrl(thumbnail),
    });
  } catch {
    errorMsg.value = 'Unable to load this image.';
  }
}

function triggerRefUpload() {
  refFileInput.value?.click();
}

async function onRefFileSelected(e: Event) {
  const file = takeFile(e);
  if (!file || store.referenceImages.length >= 14) return;
  const source = await putBlob(new Blob([await file.arrayBuffer()], { type: file.type }));
  store.addReferenceImage(createReferenceAsset(source, 'upload', { sourceUri: getFileSourceUri(file) }));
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
    && store.nodes.length > 1;
}

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (reductionDialog.value?.open) return;
  const key = e.key.toLowerCase();
  const isSpace = e.code === 'Space' || e.key === ' ';
  const isArrowUp = e.key === 'ArrowUp';
  const isArrowDown = e.key === 'ArrowDown';
  const isArrowLeft = e.key === 'ArrowLeft';
  const isArrowRight = e.key === 'ArrowRight';
  const isCommand = e.ctrlKey || e.metaKey;
  const isUndo = isCommand && !e.shiftKey && key === 'z';
  const isRedo = isCommand && (key === 'y' || (e.shiftKey && key === 'z'));
  const isBrushModeToggle = key === 'x';

  if ((isUndo || isRedo) && isMaskEditorEnabled.value && !isTypingTarget(e.target)) {
    e.preventDefault();
    if (isUndo) undoMaskStroke();
    else redoMaskStroke();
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
  if (!isHoldingParentPreviewKey.value || !isShowingParentPreview.value) return;

  e.preventDefault();
  openPreviewedVersion();
}

function openPreviewedVersion() {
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
    canRedo: false,
    hasMask: false,
    isDirty: false,
    targetNodeId: null,
  };
});
</script>

<template>
  <!-- In the title bar, so it never covers the image. -->
  <Teleport defer to="#canvas-tools">
    <div v-show="isActive" class="flex items-center gap-3 whitespace-nowrap text-sm app-region-no-drag">
      <button
        class="w-6 h-6 rounded-full border border-border text-textMuted hover:text-primary hover:border-primary transition-colors text-xs flex items-center justify-center"
        @click="zoomOutCanvas"
        :disabled="!activeImageNode">
        -
      </button>
      <span class="text-textMuted text-xs min-w-[72px] text-center tabular-nums">Zoom: {{ canvasView.zoomPercent }}%</span>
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
        class="hidden text-[11px] transition-colors 2xl:inline"
        :class="canvasView.canPan ? 'text-textMuted opacity-100' : 'text-textMuted opacity-40'">
        Ctrl+drag to pan
      </span>
      <button
        class="hover:text-primary transition-colors flex items-center gap-1 text-xs"
        :class="{ 'text-primary': useSearchGrounding }"
        v-if="supportsSearch(model)"
        aria-label="Search Grounding" :aria-pressed="useSearchGrounding"
        @click="useSearchGrounding = !useSearchGrounding"
        title="Enable Google Search Grounding to let the AI fetch realtime data for prompt accuracy.">
        <Search :size="12" /> <span class="hidden lg:inline">Search Grounding</span>
        <Info :size="10" class="opacity-50 inline-block" />
      </button>
      <TitleMenu id="density-options" label="Pixel Density" :icon="Grid3x3" is-toggle :pressed="isDensityOverlayEnabled"
        title="Show the generated size divided by the covered layer area" :disabled="!activeImageNode || isMaskEditorEnabled"
        @press="isDensityOverlayEnabled = !isDensityOverlayEnabled" @open="open => isDensityOptionsOpen = open">
        <div class="flex flex-col gap-3">
          <label class="flex flex-col gap-2">
            <span class="flex justify-between">Overlay opacity <span class="tabular-nums text-text-muted">{{ formatOpacity(densityOverlayOpacity) }}</span></span>
            <input v-model.number="densityOverlayOpacity" type="range" min="0.2" max="0.95" step="0.05" class="gv-mask-range w-full"
              :style="rangeFillStyle(densityOverlayOpacity, 0.2, 0.95)" :disabled="!isDensityOverlayEnabled" />
          </label>
          <p class="flex justify-between">Visible range
            <span class="tabular-nums text-text-muted">{{ densitySummary ? `${formatDensity(densitySummary.minDensity)} to ${formatDensity(densitySummary.maxDensity)}` : 'Calculating...' }}</span>
          </p>
          <div>
            <div class="h-2 rounded-full border border-white/10"
              style="background: linear-gradient(90deg, rgb(239,68,68) 0%, rgb(249,115,22) 38%, rgb(250,204,21) 52%, rgb(74,222,128) 100%);"></div>
            <div class="mt-1.5 flex justify-between text-[11px]">
              <span class="text-red-300">&lt; 1x</span>
              <span class="text-yellow-200">1x</span>
              <span class="text-green-300">&gt; 1x</span>
            </div>
          </div>
        </div>
      </TitleMenu>
      <TitleMenu id="compare-options" label="Compare" :icon="SquareSplitHorizontal" is-toggle :pressed="isCompareEnabled"
        title="Slide between this image and an earlier one" :disabled="activeLineageNodes.length < 2 || isMaskEditorEnabled"
        @press="isCompareEnabled = !isCompareEnabled">
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-2 font-semibold">Compare with</legend>
          <label v-for="[value, label] in COMPARE_CHOICES" :key="value" class="flex cursor-pointer items-center gap-2">
            <input v-model="compareWith" type="radio" name="compare-with" :value="value" class="accent-primary" /> {{ label }}
          </label>
        </fieldset>
      </TitleMenu>
      <TitleMenu id="upscale-options" ref="upscaleMenu" label="Upscale" :icon="Scaling"
        title="Enlarge this image with Nano Banana 3" :disabled="!branchLayerStack || isGenerating || isMaskEditorEnabled">
        <div v-if="branchLayerStack" class="flex flex-col gap-3">
          <p class="flex justify-between font-semibold">Enlarge to
            <span class="font-normal tabular-nums text-text-muted">now {{ branchLayerStack.documentWidth }} × {{ branchLayerStack.documentHeight }}</span>
          </p>
          <div class="grid grid-cols-3 gap-1.5">
            <button v-for="size in UPSCALE_SIZES" :key="size" :disabled="!!upscaleRefusal(documentSize, size)" :title="upscaleRefusal(documentSize, size)"
              class="rounded-lg border border-primary/60 py-2 font-bold text-primary transition-colors hover:bg-primary hover:text-[#000] disabled:pointer-events-none disabled:border-border disabled:text-text-muted/50"
              @click="upscale(size)">{{ size }}</button>
          </div>
          <p class="leading-relaxed text-text-muted">
            Nano Banana 3 keeps the composition and adds detail. Google bills one image, at the size it returns.
          </p>
        </div>
      </TitleMenu>
    </div>
  </Teleport>

  <main v-show="isActive" class="flex-1 relative bg-[#111] overflow-hidden flex flex-col">
    <div class="flex-1 flex overflow-hidden p-8 items-center justify-center">
      <template v-if="activeImageNode">
        <div class="relative w-full h-full">
          <CanvasSelection
            :key="activeImageNode.id"
            ref="canvasRef"
            :imageSrc="canvasSrc"
            :original-source="cropSource"
            :detail="previews.detail.value"
            :compare-src="compareNode && getSharpestPreview(compareNode)"
            :compare-detail="previews.compareDetail.value"
            :is-transparent="isTransparentDocument"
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
            :fade-ratio="autoMaskRatio"
            @cropped="handleCrop"
            @mask-updated="handleMaskUpdated"
            @mask-state-change="handleMaskStateChange"
            @update:ratio="r => aspectRatio = r"
            @update:selection-px="handleSelectionPx"
            @update:view="handleCanvasView"
            @update:brush-radius="r => maskBrushRadius = r"
            @update:brush-hardness="h => maskBrushHardness = h" />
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
          <p class="text-sm text-primary animate-pulse font-medium">{{ preparationLabel || 'Nano Banana generating...' }}</p>
        </div>
      </template>
    </div>
  </main>

  <aside v-show="isActive" class="w-80 bg-surface border-l border-border flex flex-col relative">
    <BranchPanel v-if="isShowingParentPreview && branchSteps.length" :steps="branchSteps" :current-id="store.activeNodeId"
      :sub-image-counts="subImageCounts" :thumbnail="getNodePreviewImage"
      @preview="id => previewedNodeId = id" @open="openPreviewedVersion" />
    <div
      v-if="errorMsg"
      class="absolute top-0 left-0 w-full bg-red-900/40 text-red-200 text-xs p-2 z-50 break-words border-b border-red-500/50">
      {{ errorMsg }}
      <button
        @click="errorMsg = ''"
        class="float-right font-bold ml-2 cursor-pointer text-red-100 hover:text-white">&times;</button>
    </div>

    <div role="tablist" aria-label="Generation sidebar sections"
      class="grid h-9 shrink-0 grid-cols-2 border-b border-border bg-background/60">
      <button v-for="tab in SIDEBAR_TABS" :key="tab.id" role="tab"
        :aria-selected="activeSidebarTab === tab.id"
        :disabled="tab.id === 'mask' && !canEditMasks"
        :title="`${tab.label} (${tab.shortcut})`"
        class="relative flex items-center justify-center gap-1.5 whitespace-nowrap text-xs font-medium transition-colors after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:transition-colors disabled:cursor-not-allowed disabled:opacity-40"
        :class="activeSidebarTab === tab.id
          ? 'bg-surface text-text-main after:bg-primary'
          : 'text-text-muted hover:text-text-main after:bg-transparent'"
        @click="setSidebarTab(tab.id)">
        <component :is="tab.icon" :size="13" :class="{ 'text-primary': activeSidebarTab === tab.id }" />
        {{ tab.label }}
        <kbd class="ml-0.5 font-sans text-[10px] font-normal text-text-muted/70">{{ tab.shortcut }}</kbd>
      </button>
    </div>

    <div class="p-4 flex flex-col gap-4 flex-1 overflow-y-auto">
      <div v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <label for="image-model" class="text-xs text-textMuted font-medium uppercase tracking-wider">Models</label>
          <button title="Refresh Google image models" aria-label="Refresh Google image models"
            :disabled="loadingModels || !store.apiKey.trim()" @click="refreshModels++"
            class="text-textMuted hover:text-primary disabled:opacity-50">
            <RotateCcw :size="14" :class="{ 'animate-spin': loadingModels }" />
          </button>
        </div>
        <select id="image-model" v-model="model" :title="model" @change="rememberModel"
          class="w-full bg-background border border-border rounded p-2 text-sm focus:outline-none focus:border-primary">
          <option v-for="entry in models" :key="entry.id" :value="entry.id">{{ entry.label }}</option>
        </select>
        <p v-if="modelWarning" class="text-xs text-primary">{{ modelWarning }}</p>
      </div>

      <div v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2">
        <div class="flex items-center gap-2">
          <label class="mr-auto text-xs text-textMuted font-medium uppercase tracking-wider">Aspect Ratio</label>
          <span v-if="isAutoRatio" data-auto-ratio title="Ratio picked by Auto Snap" class="text-xs tabular-nums text-text-muted">{{ aspectRatio }}</span>
          <button :aria-pressed="isAutoRatio" @click="isAutoRatio = !isAutoRatio"
            :title="isAutoRatio ? 'Choose a ratio yourself' : 'Follow the image or the drawn zone'"
            class="rounded border px-2 py-1 text-xs font-semibold transition-colors"
            :class="isAutoRatio
              ? 'border-primary bg-primary text-[#000]'
              : 'border-border bg-background hover:border-primary/50 hover:text-primary'">Auto Snap</button>
        </div>
        <div v-if="!isAutoRatio" class="grid grid-cols-5 gap-1">
          <template v-for="r in supportedAspectRatios" :key="r">
            <button
              @click="aspectRatio = r"
              class="bg-background border border-border rounded py-1 text-[10px] transition-colors leading-tight"
              :class="{ 'border-primary text-primary': aspectRatio === r }">{{ r }}</button>
          </template>
        </div>
      </div>

      <div v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Resolution</label>
          <button v-if="supportsTransparency(model)" :aria-pressed="isTransparentBackground" :disabled="!!activeCropData || hasSelectionZone"
            :title="activeCropData || hasSelectionZone ? 'Not available for a zone' : 'Generate the subject without a background'"
            class="rounded border px-2 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40"
            :class="isTransparentBackground
              ? 'border-primary bg-primary text-[#000]'
              : 'border-border bg-background hover:border-primary/50 hover:text-primary'"
            @click="isTransparentBackground = !isTransparentBackground">Transparent</button>
        </div>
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

      <div v-show="activeSidebarTab === 'prompt'" class="flex h-9 shrink-0 items-center gap-2.5 rounded-lg border px-2 text-xs transition-colors"
        :class="isAutoMaskEnabled ? 'border-primary/40 bg-primary/5' : 'border-border'">
        <label class="flex cursor-pointer items-center gap-2 font-bold" title="Fades the edges of the drawn zone into the image">
          <input id="auto-mask" v-model="isAutoMaskEnabled" type="checkbox" class="size-4 shrink-0 accent-primary" />
          Auto mask
        </label>
        <template v-if="isAutoMaskEnabled">
          <input v-model.number="autoMaskFade" type="range" :min="FADE_MIN" :max="FADE_MAX" step="1" aria-label="Fade width"
            class="gv-mask-range min-w-0 flex-1" :style="rangeFillStyle(autoMaskFade, FADE_MIN, FADE_MAX)" />
          <span class="w-8 text-right text-[11px] tabular-nums text-primary">{{ autoMaskFade }}%</span>
        </template>
      </div>

      <div v-show="activeSidebarTab === 'prompt' && thinkingLevels.length" class="flex flex-col gap-2">
        <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Thinking Level</label>
        <div class="flex gap-1">
          <button v-for="level in thinkingLevels" :key="level" @click="thinkingLevel = level"
            class="flex-1 bg-background border border-border rounded py-1 text-xs transition-colors"
            :class="{ 'border-primary text-[#000] bg-primary font-bold': thinkingLevel === level }">{{ level }}</button>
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
                <img v-if="isPrimaryReferenceImplicit && activeImageNode"
                  :src="getNodePreviewImage(activeImageNode)"
                  :title="displayedPrimaryReference.sourceUri || displayedPrimaryReference.kind"
                  class="w-full h-full object-contain opacity-90" />
                <ScaledImage v-else
                  :source="displayedPrimaryReference.dataUrl"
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
              <ScaledImage :source="img.dataUrl" :title="img.sourceUri || img.kind" class="w-full h-full object-cover rounded opacity-80" />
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

          <div class="grid grid-cols-2 gap-1">
            <button aria-label="Undo" title="Undo the last stroke (Ctrl+Z)" :disabled="!isMaskEditorEnabled || !maskEditorState.canUndo"
              class="flex items-center justify-center rounded-xl border border-border text-text-muted transition-colors hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
              @click="undoMaskStroke">
              <Undo2 :size="14" />
            </button>
            <button aria-label="Redo" title="Redo the last stroke (Ctrl+Y)" :disabled="!isMaskEditorEnabled || !maskEditorState.canRedo"
              class="flex items-center justify-center rounded-xl border border-border text-text-muted transition-colors hover:border-primary hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
              @click="redoMaskStroke">
              <Redo2 :size="14" />
            </button>
          </div>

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
          Brush directly on the generation canvas. Ctrl+Z undoes a stroke, Ctrl+Y redoes it, Ctrl+drag pans when zoomed.
        </p>
      </div>

      <div v-show="activeSidebarTab === 'prompt'" class="flex flex-col gap-2 flex-1">
        <div class="flex items-center justify-between">
          <label class="text-xs text-textMuted font-medium uppercase tracking-wider">Prompt</label>
          <PromptLibrary @pick="insertPrompt" />
        </div>
        <textarea
          ref="promptInput"
          data-tour="prompt"
          v-model="prompt"
          :disabled="isGenerating"
          class="min-h-32 flex-1 bg-background border border-border rounded p-3 text-sm resize-none focus:outline-none focus:border-primary transition-colors disabled:opacity-50"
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
      <div class="flex gap-2">
        <button v-if="isRetrying && !isGenerating" @click="cancelRetry"
          title="Go back to the image, without retrying"
          class="flex min-w-0 flex-1 items-center justify-center gap-2 rounded border border-border bg-surface py-3 font-semibold transition-colors hover:border-text-muted hover:bg-surface-hover">
          <X :size="17" /> Cancel
        </button>
        <button v-else-if="canRetry && !isGenerating" @click="startRetry"
          title="Go back before this generation, with its zone, references and prompt"
          class="flex min-w-0 flex-1 items-center justify-center gap-2 rounded border border-primary/60 bg-surface py-3 font-semibold text-primary transition-colors hover:bg-primary/10">
          <RotateCcw :size="17" /> Retry
        </button>
        <button
          data-tour="generate"
          @click="onGenerate"
          :disabled="isGenerating"
          class="min-w-0 flex-1 bg-primary hover:bg-primaryHover text-[#000] font-semibold py-3 flex justify-center items-center gap-2 rounded shadow-[0_0_15px_rgba(250,204,21,0.2)] transition-all disabled:opacity-50 disabled:cursor-not-allowed">
          <Loader2 v-if="isGenerating" :size="20" class="animate-spin" />
          {{ generateButtonLabel }}
        </button>
      </div>
    </div>
  </aside>

  <dialog ref="reductionDialog" aria-labelledby="reduction-title"
    class="m-auto w-full max-w-md rounded-2xl border border-primary/30 bg-surface text-text-main shadow-[0_20px_80px_rgba(0,0,0,0.8)] backdrop:bg-black/80 app-region-no-drag">
    <form method="dialog" class="flex flex-col gap-5 p-7">
      <h2 id="reduction-title" class="flex items-center gap-3 text-lg font-bold">
        <TriangleAlert :size="22" class="shrink-0 text-primary" />
        {{ pendingReductions.length > 1 ? 'These references will be reduced' : 'This reference will be reduced' }}
      </h2>
      <ul class="flex max-h-60 flex-col gap-2 overflow-y-auto">
        <li v-for="{ label, from, to } in pendingReductions" :key="label"
          class="rounded-lg border border-border bg-background px-3 py-2.5 text-sm">
          <span class="block text-xs text-text-muted">{{ label }}</span>
          {{ from.width }} × {{ from.height }} px →
          <strong class="text-primary">{{ to.width }} × {{ to.height }} px</strong>
        </li>
      </ul>
      <p class="text-sm leading-relaxed text-text-muted">
        Google will receive a smaller copy, limited to the {{ reductionResolution }} generation size and to 20 MB per request.
        Your original stays untouched in this project.
      </p>
      <div class="flex justify-end gap-3">
        <button value="cancel"
          class="px-5 py-2.5 rounded-xl border border-border text-sm font-medium hover:bg-surface-hover transition-colors">Cancel</button>
        <button value="confirm"
          class="px-5 py-2.5 rounded-xl bg-primary text-[#000] text-sm font-bold hover:bg-primary-hover transition-colors">Reduce and generate</button>
      </div>
    </form>
  </dialog>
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

.fade-enter-active { transition: opacity 0.15s ease; }
.fade-leave-active { transition: opacity 0.25s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
