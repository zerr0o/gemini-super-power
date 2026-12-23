import type { Component } from 'vue'
import { Settings, Upload, Type, Move, Image, GitBranch, Brush, Layers, Download, Sparkles } from 'lucide-vue-next'

export interface OnboardingStep {
  target: string
  tab?: string
  sidebarTab?: string
  title: string
  description: string
  icon?: Component
  media?: string
  position?: 'top' | 'bottom' | 'left' | 'right'
  optional?: boolean
}

export const onboardingSteps: OnboardingStep[] = [
  {
    target: '[data-tour="api-key"]',
    tab: 'settings',
    title: 'Set up your API key',
    description: 'First, paste your Gemini API key here. You can get one free from Google AI Studio.',
    icon: Settings,
    position: 'left',
  },
  {
    target: '[data-tour="import"]',
    tab: 'generation',
    title: 'Import your image',
    description: 'Click to browse and load an image as your starting point. This becomes the root of your generation tree.',
    icon: Upload,
    position: 'right',
  },
  {
    target: '[data-tour="canvas"]',
    tab: 'generation',
    title: 'Draw your edit zone',
    description: 'Select the area you want to modify. Only this region will be regenerated.',
    icon: Move,
    position: 'right',
  },
  {
    target: '[data-tour="references"]',
    tab: 'generation',
    sidebarTab: 'prompt',
    title: 'Use references',
    description: 'Ref 1 can be the selection itself. If left empty, it auto-falls back to the active image. Add more references to guide style or content.',
    icon: Image,
    position: 'left',
  },
  {
    target: '[data-tour="prompt"]',
    tab: 'generation',
    sidebarTab: 'prompt',
    title: 'Describe what you want',
    description: 'Enter your prompt here. Be specific about what to change and what NOT to change: "don\'t change background", "don\'t change position", "don\'t change anything except the hat".',
    icon: Type,
    position: 'left',
  },
  {
    target: '[data-tour="generate"]',
    tab: 'generation',
    sidebarTab: 'prompt',
    title: 'Generate',
    description: 'Once your prompt, selection zone and references are set, hit Generate to create a new image. Each generation creates a new node in your history.',
    icon: Sparkles,
    position: 'left',
  },
  {
    target: '[data-tour="mask-brush"]',
    tab: 'generation',
    sidebarTab: 'mask',
    title: 'Refine the blend',
    description: 'Auto mask already fades the edges of your zone into the image. Paint here to choose what the new image shows or hides. X toggles Hide/Reveal, Z previews the mask, Ctrl+Z and Ctrl+Y undo and redo.',
    icon: Brush,
    position: 'left',
  },
  {
    target: '[data-tour="mask-studio"]',
    tab: 'masks',
    title: 'Refine masks across layers',
    description: 'For fine control, use the dedicated Mask Studio. Edit masks for any layer in your branch.',
    icon: Layers,
    position: 'bottom',
    optional: true,
  },
  {
    target: '[data-tour="history"]',
    tab: 'history',
    title: 'Branch your history',
    description: 'Each generation creates a new node. Use Retry to change a prompt from the same starting point, and hold A on the image to walk through the versions.',
    icon: GitBranch,
    position: 'bottom',
  },
  {
    target: '[data-tour="export"]',
    tab: 'generation',
    title: 'Export your work',
    description: 'Export as PNG, a layer package with manifest, or a multi-layer PSD for Photoshop. A whole project can be exported from the project list.',
    icon: Download,
    position: 'bottom',
  },
]
