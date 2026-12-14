<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'
import { type ComboMilestone, parseComboMilestone } from './comboAudio'

const props = defineProps<{
  milestone: ComboMilestone | null
  triggerKey: number
}>()

const emit = defineEmits<{
  done: []
}>()

const activeMilestone = ref<ComboMilestone | null>(null)
const runId = ref(0)
const liveAnnouncement = ref('')
let dismissTimer: ReturnType<typeof setTimeout> | undefined

function clearEffect() {
  if (dismissTimer !== undefined) {
    clearTimeout(dismissTimer)
    dismissTimer = undefined
  }
  activeMilestone.value = null
  liveAnnouncement.value = ''
}

function trigger(milestone: ComboMilestone) {
  clearEffect()
  activeMilestone.value = milestone
  runId.value++
  liveAnnouncement.value = `达成 ${milestone} 连击！`
  dismissTimer = setTimeout(() => {
    dismissTimer = undefined
    activeMilestone.value = null
    liveAnnouncement.value = ''
    emit('done')
  }, 3500)
}

watch(
  [() => props.milestone, () => props.triggerKey],
  ([nextMilestone, nextKey]) => {
    const valid = parseComboMilestone(nextMilestone)
    if (!valid || nextKey <= 0) {
      clearEffect()
      return
    }
    trigger(valid)
  },
)

onUnmounted(clearEffect)

defineExpose({ clear: clearEffect })
</script>

<template>
  <div class="combo-fx-root" aria-hidden="false">
    <div class="sr-only" aria-live="polite" aria-atomic="true">{{ liveAnnouncement }}</div>
    <div
      v-if="activeMilestone"
      :key="runId"
      class="combo-fx-overlay"
      :class="`combo-fx-tier-${activeMilestone}`"
      :data-combo-milestone="activeMilestone"
      aria-hidden="true"
    >
      <svg class="combo-fx-stage" viewBox="0 0 1000 1000" preserveAspectRatio="none">
        <g v-for="side in [1, -1]" :key="side" :transform="side === -1 ? 'translate(1000 0) scale(-1 1)' : undefined">
          <path v-if="activeMilestone === 5" d="M310 -10 164 157 211 149 67 371 136 343 48 540 115 506 62 735 144 701 37 1010" />
          <path v-else-if="activeMilestone === 10" d="M380 -10 155 128 226 123 43 316 116 301 28 492 92 469 39 652 164 780 95 753 301 1010" />
          <path v-else d="M440 -10 243 94 323 93 79 236 151 228 31 427 97 392 37 610 102 581 65 721 267 876 184 866 426 1010" />
          <path class="combo-fork" v-if="activeMilestone === 5" d="M67 371 36 283 28 304 -5 219M62 735 194 821 169 828 262 947" />
          <path class="combo-fork" v-else-if="activeMilestone === 10" d="M155 128 65 103 84 133 -5 127M116 301 184 265 164 305 257 226M39 652 53 785 29 763 -5 942" />
          <path class="combo-fork" v-else d="M243 94 112 51 127 84 -5 44M79 236 34 197 45 241 -5 225M151 228 217 202 192 251 335 153M37 610 136 676 121 644 214 712M65 721 15 834 56 812 -5 982M267 876 354 862 328 895 464 934" />
        </g>
      </svg>

      <div class="combo-toast">
        <svg class="combo-toast-icon" viewBox="0 0 24 24" width="24" height="24">
          <path d="M13 2 4 14h6l-1 8 11-13h-6z" />
        </svg>
        <span>{{ activeMilestone }} 连击达成！</span>
      </div>
    </div>
  </div>
</template>
