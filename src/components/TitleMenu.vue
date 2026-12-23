<script setup lang="ts">
import { ref, type Component } from 'vue';
import { ChevronDown } from 'lucide-vue-next';

// A title bar tool: a button, and a menu that opens on demand below it.
const props = defineProps<{
  id: string;
  label: string;
  title: string;
  icon: Component;
  /** Without it, the button only opens the menu. */
  isToggle?: boolean;
  pressed?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{ press: []; open: [isOpen: boolean] }>();
const anchor = ref<HTMLElement | null>(null);
const menu = ref<HTMLElement | null>(null);

// The browser closes a popover on Escape or an outside click, but does not place it.
function place(event: Event) {
  emit('open', (event as ToggleEvent).newState === 'open');
  const box = anchor.value?.getBoundingClientRect();
  if (!box || !menu.value) return;
  menu.value.style.left = `${Math.min(box.left, innerWidth - 264)}px`;
  menu.value.style.top = `${box.bottom + 14}px`;
}
defineExpose({ close: () => menu.value?.hidePopover() });
</script>

<template>
  <div ref="anchor" class="flex items-center gap-1">
    <button :aria-label="label" :title="title" :disabled="disabled"
      :aria-pressed="isToggle ? !!pressed : undefined" :popovertarget="isToggle ? undefined : props.id"
      class="flex items-center gap-1 text-xs transition-colors hover:text-primary disabled:pointer-events-none disabled:opacity-40"
      :class="{ 'text-primary': pressed }" @click="isToggle && emit('press')">
      <component :is="icon" :size="12" /> <span class="hidden xl:inline">{{ label }}</span>
    </button>
    <button :popovertarget="props.id" :aria-label="`${label} options`" :title="`${label} options`" :disabled="disabled"
      class="rounded p-0.5 text-text-muted transition-colors hover:text-primary disabled:pointer-events-none disabled:opacity-40">
      <ChevronDown :size="13" />
    </button>
    <div :id="props.id" ref="menu" popover @beforetoggle="place"
      class="inset-auto w-64 whitespace-normal rounded-xl border border-border bg-surface p-3 text-xs text-text-main shadow-xl">
      <slot />
    </div>
  </div>
</template>
