<script setup lang="ts">
/**
 * Original local inline SVG Avatar component (Phase 4).
 *
 * Asset provenance & license:
 * - 100% original rounded geometric vector artwork authored for `remember_words`.
 * - Free base avatars (`boy`, `girl`, `neutral`) combine independently with optional
 *   character skins (`rain_postman`, `star_navigator`).
 * - No external URLs, no copyrighted characters/logos/palettes.
 * - Shown on Home and DressupShop only; never placed in the study input area.
 */
import { computed } from 'vue'
import {
  BASE_AVATARS,
  getCharacterSkinAsset,
  normalizeBaseAvatar,
  type BaseAvatarId,
} from './rewardsData'

const props = withDefaults(defineProps<{
  baseAvatar?: BaseAvatarId | string | null
  skinId?: string | null
  size?: 'sm' | 'md' | 'lg'
  decorative?: boolean
}>(), {
  baseAvatar: 'neutral',
  skinId: null,
  size: 'md',
  decorative: false,
})

const avatarId = computed<BaseAvatarId>(() => normalizeBaseAvatar(props.baseAvatar))
const skin = computed(() => getCharacterSkinAsset(props.skinId))
const skinKey = computed(() => skin.value?.visualKey ?? null)

const avatarLabel = computed(() => {
  const baseName = BASE_AVATARS.find(a => a.id === avatarId.value)?.name ?? '好奇伙伴'
  return skin.value ? `${baseName}（穿戴${skin.value.fallbackName}）` : baseName
})

const backdropFill = computed(() => {
  if (skinKey.value === 'rain_postman') return '#dff2fe'
  if (skinKey.value === 'star_navigator') return '#1f335c'
  if (avatarId.value === 'boy') return '#e3f4ff'
  if (avatarId.value === 'girl') return '#ffedf3'
  return '#e6f8ee'
})

const backdropRing = computed(() => {
  if (skinKey.value === 'rain_postman') return '#f5be35'
  if (skinKey.value === 'star_navigator') return '#66c5d9'
  if (avatarId.value === 'boy') return '#7ac3ed'
  if (avatarId.value === 'girl') return '#f29cba'
  return '#74cf9b'
})

const shirtFill = computed(() => {
  if (skinKey.value === 'rain_postman') return '#f7c53b'
  if (skinKey.value === 'star_navigator') return '#34518c'
  if (avatarId.value === 'boy') return '#3a9fd6'
  if (avatarId.value === 'girl') return '#ea779f'
  return '#47b47c'
})
</script>

<template>
  <span
    :class="['reward-avatar', `reward-avatar--${size}`, skinKey ? `reward-avatar--skin-${skinKey}` : '']"
    :aria-hidden="decorative ? 'true' : undefined"
    :role="decorative ? undefined : 'img'"
    :aria-label="decorative ? undefined : avatarLabel"
  >
    <svg viewBox="0 0 120 120" class="reward-avatar-svg" focusable="false" aria-hidden="true">
      <!-- Backdrop circle -->
      <circle cx="60" cy="60" r="56" :fill="backdropFill" :stroke="backdropRing" stroke-width="5" />

      <!-- Skin backdrop accents -->
      <g v-if="skinKey === 'rain_postman'" opacity="0.85">
        <path d="M26 28c0 4-3 7-3 7s-3-3-3-7a3 3 0 0 1 6 0Z" fill="#5fb4ee" />
        <path d="M97 34c0 3.5-2.5 6-2.5 6s-2.5-2.5-2.5-6a2.5 2.5 0 0 1 5 0Z" fill="#5fb4ee" />
        <path d="M22 60c0 3-2 5-2 5s-2-2-2-5a2 2 0 0 1 4 0Z" fill="#7dc6f5" />
      </g>
      <g v-else-if="skinKey === 'star_navigator'">
        <circle cx="24" cy="30" r="2.2" fill="#ffe794" />
        <circle cx="96" cy="28" r="2.5" fill="#9ae8f5" />
        <circle cx="19" cy="62" r="1.8" fill="#ffffff" opacity="0.85" />
        <circle cx="100" cy="60" r="2" fill="#ffe794" />
        <path d="M88 42l1.8 3.6 3.8.6-2.8 2.6.7 3.8-3.5-1.9-3.5 1.9.7-3.8-2.8-2.6 3.8-.6Z" fill="#ffd966" />
      </g>

      <!-- Star Navigator back cape -->
      <path
        v-if="skinKey === 'star_navigator'"
        d="M24 94Q60 76 96 94L102 110Q60 120 18 110Z"
        fill="#243a6b"
      />

      <!-- Girl back hair buns -->
      <g v-if="avatarId === 'girl'">
        <circle cx="32" cy="44" r="12" fill="#5b4054" />
        <circle cx="88" cy="44" r="12" fill="#5b4054" />
        <circle cx="34" cy="46" r="4" fill="#f79bb9" />
        <circle cx="86" cy="46" r="4" fill="#f79bb9" />
      </g>

      <!-- Shoulders / torso -->
      <path d="M27 107c2-18 15-27 33-27s31 9 33 27c-9 6-20 9-33 9s-24-3-33-9Z" :fill="shirtFill" />

      <!-- Neck -->
      <rect x="52" y="72" width="16" height="14" rx="7" fill="#f5c6a3" />

      <!-- Ears -->
      <circle cx="33" cy="59" r="7" fill="#f5c6a3" />
      <circle cx="87" cy="59" r="7" fill="#f5c6a3" />

      <!-- Head (rounded friendly silhouette) -->
      <rect x="35" y="33" width="50" height="48" rx="23" fill="#ffdbb8" />

      <!-- Soft cheeks -->
      <ellipse cx="45" cy="64" rx="5" ry="3.2" fill="#f6a09a" opacity="0.55" />
      <ellipse cx="75" cy="64" rx="5" ry="3.2" fill="#f6a09a" opacity="0.55" />

      <!-- Eyes & cheerful smile -->
      <circle cx="49" cy="56" r="3.6" fill="#23374d" />
      <circle cx="71" cy="56" r="3.6" fill="#23374d" />
      <circle cx="50.3" cy="54.8" r="1.2" fill="#ffffff" />
      <circle cx="72.3" cy="54.8" r="1.2" fill="#ffffff" />
      <path d="M53 66q7 6 14 0" fill="none" stroke="#a65249" stroke-width="3" stroke-linecap="round" />

      <!-- Base avatar hair (distinct per boy/girl/neutral, compatible with hats/helmets) -->
      <g v-if="avatarId === 'boy'">
        <path
          d="M34 52c0-16 11-24 26-24s26 8 26 24c-5-8-14-12-26-12s-21 4-26 12Z"
          fill="#3f5268"
        />
        <path d="M51 30q6-8 15-4q-5 3-7 7Z" fill="#3f5268" />
      </g>
      <g v-else-if="avatarId === 'girl'">
        <path
          d="M34 54c0-17 11-25 26-25s26 8 26 25c-6-9-13-13-20-13-5 0-8 3-13 4-7 1-14 3-19 9Z"
          fill="#5b4054"
        />
      </g>
      <g v-else>
        <path
          d="M35 51c1-15 11-22 25-22s24 7 25 22c-6-7-14-10-25-10s-19 3-25 10Z"
          fill="#3a6657"
        />
        <path
          v-if="!skinKey"
          d="M60 28c0-7 6-11 11-9-1 5-5 9-11 9Zm0 0c-5 0-9-4-10-8 5-2 10 2 10 8Z"
          fill="#63c787"
        />
      </g>

      <!-- Skin overlay 1: Rain Postman (雨天邮差) -->
      <g v-if="skinKey === 'rain_postman'">
        <!-- Raincoat collar & buttons -->
        <path d="M44 82l16 12 16-12" fill="none" stroke="#d99616" stroke-width="3.5" stroke-linejoin="round" />
        <circle cx="60" cy="99" r="2.6" fill="#c97b14" />
        <circle cx="60" cy="108" r="2.6" fill="#c97b14" />
        <!-- Crossbody postman satchel strap & tiny envelope badge -->
        <path d="M38 86L76 112" stroke="#8a5634" stroke-width="6" stroke-linecap="round" />
        <rect x="65" y="95" width="18" height="13" rx="3" fill="#fff9eb" stroke="#8a5634" stroke-width="2" />
        <path d="M66 96l8 6 8-6" fill="none" stroke="#d4842a" stroke-width="2" stroke-linejoin="round" />
        <!-- Rounded yellow rain hat -->
        <path d="M29 41c4-14 16-22 31-22s27 8 31 22Z" fill="#f7c53b" stroke="#d99616" stroke-width="2.5" />
        <ellipse cx="60" cy="41" rx="34" ry="7" fill="#ffd966" stroke="#d99616" stroke-width="2.5" />
        <rect x="52" y="25" width="16" height="9" rx="3" fill="#fff9eb" stroke="#d99616" stroke-width="1.6" />
        <path d="M53 26l7 4.5 7-4.5" fill="none" stroke="#3aa0d8" stroke-width="1.6" />
      </g>

      <!-- Skin overlay 2: Star Navigator (星空领航员) -->
      <g v-else-if="skinKey === 'star_navigator'">
        <!-- Explorer cape clasp & golden star emblem -->
        <path d="M41 83Q60 95 79 83" fill="none" stroke="#66c5d9" stroke-width="4" stroke-linecap="round" />
        <circle cx="60" cy="91" r="6" fill="#ffd666" stroke="#c98e1e" stroke-width="1.8" />
        <path d="M60 87l1.3 2.7 3 .4-2.2 2.1.5 3-2.6-1.4-2.6 1.4.5-3-2.2-2.1 3-.4Z" fill="#2b4580" />
        <!-- Translucent star-navigator visor helmet rim + star antenna -->
        <line x1="60" y1="22" x2="60" y2="12" stroke="#66c5d9" stroke-width="3" stroke-linecap="round" />
        <circle cx="60" cy="11" r="4.2" fill="#ffd966" />
        <path
          d="M28 57c0-20 14-35 32-35s32 15 32 35c0 12-5 21-13 26H41c-8-5-13-14-13-26Z"
          fill="#bfefff"
          fill-opacity="0.18"
          stroke="#66c5d9"
          stroke-width="3.2"
        />
        <path d="M36 41q6-11 19-14" fill="none" stroke="#ffffff" stroke-width="2.8" stroke-linecap="round" opacity="0.7" />
      </g>
    </svg>
  </span>
</template>
