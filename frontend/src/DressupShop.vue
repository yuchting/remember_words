<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import RewardAvatar from './RewardAvatar.vue'
import {
  BASE_AVATARS,
  categoryLabel,
  findEquippedItemName,
  formatLedgerReason,
  formatLocalTime,
  getCharacterSkinAsset,
  getStudyThemeAsset,
  normalizeBaseAvatar,
  parseStalePriceError,
  studyThemeClass,
  visibleShopItems,
  type BaseAvatarId,
  type CatalogItem,
  type LedgerEntry,
  type LedgerPage,
  type RedeemResponse,
  type RewardCategory,
  type RewardLoadout,
  type RewardsState,
} from './rewardsData'

type RequestFn = <T>(path: string, method?: string, body?: unknown) => Promise<T>
type ShopTab = 'character_skin' | 'study_theme' | 'title' | 'ledger'

const props = defineProps<{
  request: RequestFn
  rewards: RewardsState | null
  username: string
}>()

const emit = defineEmits<{
  updated: [state: RewardsState]
  back: []
}>()

const tab = ref<ShopTab>('character_skin')
const busy = ref(false)
const error = ref('')
const notice = ref('')

// Non-charging live preview state (never modifies backend until user explicitly equips)
const previewAvatar = ref<BaseAvatarId | null>(null)
const previewSkinId = ref<string | null | undefined>(undefined)
const previewThemeId = ref<string | null | undefined>(undefined)
const previewTitleId = ref<string | null | undefined>(undefined)

// Redemption confirmation dialog state
type ConfirmState = {
  item: CatalogItem
  expectedPrice: number
  priceChangedFrom: number | null
  staleMessage: string
}
const confirmState = ref<ConfirmState | null>(null)
const confirmButton = ref<HTMLButtonElement | null>(null)

// Cursor-paginated ledger state
const ledger = ref<LedgerEntry[]>([])
const ledgerCursor = ref<string | number | null>(null)
const ledgerLoaded = ref(false)
const ledgerLoading = ref(false)
const ledgerError = ref('')
let ledgerReqId = 0

const ownedSet = computed(() => new Set(props.rewards?.owned_ids ?? []))
const loadout = computed<RewardLoadout>(() => props.rewards?.loadout ?? {
  base_avatar: 'neutral',
  title_id: null,
  study_theme_id: null,
  character_skin_id: null,
})
const balance = computed(() => props.rewards?.balance ?? 0)
const rewardsEnabled = computed(() => props.rewards?.enabled ?? false)

const displayedAvatar = computed<BaseAvatarId>(() => previewAvatar.value ?? normalizeBaseAvatar(loadout.value.base_avatar))
const displayedSkinId = computed<string | null>(() => previewSkinId.value !== undefined ? previewSkinId.value : loadout.value.character_skin_id)
const displayedThemeId = computed<string | null>(() => previewThemeId.value !== undefined ? previewThemeId.value : loadout.value.study_theme_id)
const displayedTitleId = computed<string | null>(() => previewTitleId.value !== undefined ? previewTitleId.value : loadout.value.title_id)

const isPreviewing = computed(() =>
  previewAvatar.value !== null
  || previewSkinId.value !== undefined
  || previewThemeId.value !== undefined
  || previewTitleId.value !== undefined
)

const catalog = computed(() => props.rewards?.catalog ?? [])
const skinItems = computed(() => visibleShopItems(catalog.value, ownedSet.value, 'character_skin'))
const themeItems = computed(() => visibleShopItems(catalog.value, ownedSet.value, 'study_theme'))
const titleItems = computed(() => visibleShopItems(catalog.value, ownedSet.value, 'title'))

const equippedTitleName = computed(() => findEquippedItemName(catalog.value, displayedTitleId.value, ''))
const equippedThemeName = computed(() => findEquippedItemName(catalog.value, displayedThemeId.value, '默认主题'))
const equippedSkinName = computed(() => findEquippedItemName(catalog.value, displayedSkinId.value, '默认装扮'))
const previewThemeCssClass = computed(() => studyThemeClass(displayedThemeId.value))

const postRedeemBalance = computed(() => {
  if (!confirmState.value) return balance.value
  return balance.value - confirmState.value.expectedPrice
})
const canConfirmRedeem = computed(() =>
  !!confirmState.value
  && !busy.value
  && rewardsEnabled.value
  && confirmState.value.item.enabled
  && balance.value >= confirmState.value.expectedPrice
)

const tabs: { id: ShopTab; label: string }[] = [
  { id: 'character_skin', label: '角色形象' },
  { id: 'study_theme', label: '答题主题' },
  { id: 'title', label: '称号' },
  { id: 'ledger', label: '钻石流水' },
]

function clearPreview() {
  previewAvatar.value = null
  previewSkinId.value = undefined
  previewThemeId.value = undefined
  previewTitleId.value = undefined
}

function previewItem(item: CatalogItem) {
  error.value = ''
  if (item.category === 'character_skin') previewSkinId.value = item.id
  else if (item.category === 'study_theme') previewThemeId.value = item.id
  else if (item.category === 'title') previewTitleId.value = item.id
}

function isEquipped(item: CatalogItem): boolean {
  if (item.category === 'character_skin') return loadout.value.character_skin_id === item.id
  if (item.category === 'study_theme') return loadout.value.study_theme_id === item.id
  return loadout.value.title_id === item.id
}

function isItemPreviewed(item: CatalogItem): boolean {
  if (item.category === 'character_skin') return previewSkinId.value === item.id
  if (item.category === 'study_theme') return previewThemeId.value === item.id
  return previewTitleId.value === item.id
}

function itemDescription(item: CatalogItem): string {
  if (item.category === 'character_skin') {
    return getCharacterSkinAsset(item.id)?.description ?? '角色专属外观，与基础形象自由搭配。'
  }
  if (item.category === 'study_theme') {
    return getStudyThemeAsset(item.id)?.description ?? '仅装饰答题卡片外围边框与角标，不改变答题文字对比度。'
  }
  return '展示在主页与装扮屋的纯文本个人称号。'
}

async function refreshRewards() {
  const fresh = await props.request<RewardsState>('/rewards')
  emit('updated', fresh)
  return fresh
}

async function updateLoadout(patch: Partial<RewardLoadout>, successText: string) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const updated = await props.request<RewardLoadout>('/rewards/loadout', 'PATCH', patch)
    if (props.rewards && updated && 'base_avatar' in updated) {
      emit('updated', { ...props.rewards, loadout: updated })
    } else {
      await refreshRewards()
    }
    if (patch.base_avatar !== undefined) previewAvatar.value = null
    if (patch.character_skin_id !== undefined) previewSkinId.value = undefined
    if (patch.study_theme_id !== undefined) previewThemeId.value = undefined
    if (patch.title_id !== undefined) previewTitleId.value = undefined
    notice.value = successText
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '更新穿戴失败，请稍后重试'
  } finally {
    busy.value = false
  }
}

async function selectBaseAvatar(avatarId: BaseAvatarId) {
  await updateLoadout({ base_avatar: avatarId }, '已切换基础角色形象（免费）。')
}

async function equipItem(item: CatalogItem) {
  if (item.category === 'character_skin') {
    await updateLoadout({ character_skin_id: item.id }, `已穿戴角色皮肤「${item.name}」。`)
  } else if (item.category === 'study_theme') {
    await updateLoadout({ study_theme_id: item.id }, `已启用答题主题「${item.name}」。`)
  } else {
    await updateLoadout({ title_id: item.id }, `已佩戴称号「${item.name}」。`)
  }
}

async function restoreDefaultSlot(category: RewardCategory) {
  if (category === 'character_skin') {
    await updateLoadout({ character_skin_id: null }, '角色皮肤已恢复默认。')
  } else if (category === 'study_theme') {
    await updateLoadout({ study_theme_id: null }, '答题主题已恢复默认。')
  } else {
    await updateLoadout({ title_id: null }, '已取消佩戴称号。')
  }
}

function openRedeemConfirm(item: CatalogItem) {
  error.value = ''
  notice.value = ''
  confirmState.value = {
    item,
    expectedPrice: item.price,
    priceChangedFrom: null,
    staleMessage: '',
  }
  void nextTick(() => confirmButton.value?.focus())
}

function closeConfirm() {
  if (busy.value) return
  confirmState.value = null
}

async function confirmRedeem() {
  const current = confirmState.value
  if (!current || busy.value) return
  if (!rewardsEnabled.value) {
    error.value = '奖励功能当前已暂停，暂不可兑换新商品。'
    return
  }
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await props.request<RedeemResponse>('/rewards/redeem', 'POST', {
      item_id: current.item.id,
      expected_price: current.expectedPrice,
    })
    await refreshRewards()
    const itemName = current.item.name
    const paidPrice = result.charged ?? current.expectedPrice
    confirmState.value = null
    notice.value = result.already_owned
      ? `已拥有「${itemName}」，无需重复扣费，现在可以点击穿戴。`
      : paidPrice === 0
        ? `已免费领取「${itemName}」，现在可以点击穿戴。`
        : `已兑换「${itemName}」（支出 ${paidPrice} 钻），现在可以点击穿戴。`
    if (ledgerLoaded.value) void loadLedger(true)
  } catch (cause) {
    const errObj = cause as { status?: number; data?: unknown; message?: string }
    const stale = parseStalePriceError(errObj?.data)
    if (stale) {
      const oldPrice = current.expectedPrice
      confirmState.value = {
        ...current,
        item: { ...current.item, price: stale.currentPrice },
        expectedPrice: stale.currentPrice,
        priceChangedFrom: oldPrice,
        staleMessage: `商品价格已更新：由 ${oldPrice} 钻变为 ${stale.currentPrice} 钻。本次未扣费，请核对新价格后重新确认兑换。`,
      }
      try {
        await refreshRewards()
      } catch {
        // Keep updated price in dialog even if background refresh fails
      }
    } else {
      error.value = cause instanceof Error ? cause.message : '兑换失败，请稍后重试'
      if (errObj?.status === 409) {
        try {
          const fresh = await refreshRewards()
          const latestItem = fresh.catalog.find(entry => entry.id === current.item.id)
          if (confirmState.value && confirmState.value.item.id === current.item.id) {
            confirmState.value = {
              ...confirmState.value,
              item: latestItem ?? { ...confirmState.value.item, enabled: false },
              expectedPrice: latestItem ? latestItem.price : confirmState.value.expectedPrice,
            }
          }
        } catch {
          // Keep error visible even if background refresh fails
        }
      }
    }
  } finally {
    busy.value = false
  }
}

async function loadLedger(reset = false) {
  const reqId = ++ledgerReqId
  ledgerLoading.value = true
  ledgerError.value = ''
  const cursor = reset ? null : ledgerCursor.value
  const query = new URLSearchParams({ limit: '20' })
  if (cursor !== null && cursor !== '') query.set('cursor', String(cursor))
  try {
    const page = await props.request<LedgerPage>(`/rewards/ledger?${query}`)
    if (reqId !== ledgerReqId) return
    ledger.value = reset ? (page.items ?? []) : [...ledger.value, ...(page.items ?? [])]
    ledgerCursor.value = page.next_cursor ?? null
    ledgerLoaded.value = true
  } catch (cause) {
    if (reqId === ledgerReqId) {
      ledgerError.value = cause instanceof Error ? cause.message : '加载钻石流水失败'
    }
  } finally {
    if (reqId === ledgerReqId) ledgerLoading.value = false
  }
}

function handleTabKeydown(event: KeyboardEvent, index: number) {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
  event.preventDefault()
  const nextIndex = (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
  const nextTab = tabs[nextIndex]!
  tab.value = nextTab.id
  void nextTick(() => {
    const el = document.getElementById(`shop-tab-${nextTab.id}`)
    el?.focus()
  })
}

function handleEscape(event: KeyboardEvent) {
  if (event.key === 'Escape' && confirmState.value && !busy.value) {
    confirmState.value = null
  }
}

watch(tab, nextTab => {
  if (nextTab === 'ledger' && !ledgerLoaded.value) void loadLedger(true)
})

onMounted(() => {
  window.addEventListener('keydown', handleEscape)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleEscape)
  ledgerReqId++
})
</script>

<template>
  <section class="panel dressup-shop" aria-labelledby="shop-heading">
    <div class="shop-header">
      <div>
        <button type="button" class="text-button" :disabled="busy" @click="emit('back')">← 返回词库</button>
        <p class="eyebrow">装扮屋</p>
        <h1 id="shop-heading">我的装扮与钻石</h1>
      </div>
      <div class="shop-balance-card" aria-label="当前钻石余额">
        <span class="shop-diamond-icon" aria-hidden="true">◆</span>
        <div>
          <strong class="shop-balance-num">{{ balance }} 钻</strong>
          <span class="fine">今日已获 {{ rewards?.earned_today ?? 0 }} / {{ rewards?.daily_cap ?? 0 }} 钻</span>
        </div>
      </div>
    </div>

    <div v-if="!rewardsEnabled" class="shop-paused-banner" role="status">
      <strong>奖励功能当前已暂停</strong>
      <p class="fine">余额、钻石流水与已拥有的装扮仍可正常查看和穿戴；恢复开启后可继续兑换新商品。</p>
    </div>

    <div v-if="error" class="message error" role="alert">
      {{ error }}
      <button type="button" aria-label="关闭提示" @click="error = ''">×</button>
    </div>
    <div v-if="notice" class="message success" role="status">{{ notice }}</div>

    <!-- Equipped / live preview showcase -->
    <section class="shop-showcase" aria-label="当前形象与穿戴预览">
      <div class="shop-showcase-avatar">
        <RewardAvatar :base-avatar="displayedAvatar" :skin-id="displayedSkinId" size="lg" />
      </div>
      <div class="shop-showcase-info">
        <div class="shop-identity-row">
          <strong>{{ username }}</strong>
          <span v-if="equippedTitleName" class="reward-title-pill">{{ equippedTitleName }}</span>
          <span v-else class="badge inactive">未佩戴称号</span>
          <span v-if="isPreviewing" class="shop-preview-tag">预览中（不扣钻）</span>
        </div>
        <dl class="shop-slots-summary">
          <div>
            <dt>角色皮肤</dt>
            <dd>{{ equippedSkinName }}</dd>
          </div>
          <div>
            <dt>答题主题</dt>
            <dd>{{ equippedThemeName }}</dd>
          </div>
          <div>
            <dt>当前称号</dt>
            <dd>{{ equippedTitleName || '默认（无称号）' }}</dd>
          </div>
        </dl>
        <div v-if="isPreviewing" class="shop-preview-actions">
          <button type="button" class="secondary" :disabled="busy" @click="clearPreview">退出预览</button>
        </div>
      </div>
    </section>

    <!-- Accessible tab bar -->
    <div class="shop-tabs" role="tablist" aria-label="装扮屋分类">
      <button
        v-for="(item, idx) in tabs"
        :id="`shop-tab-${item.id}`"
        :key="item.id"
        type="button"
        role="tab"
        :aria-selected="tab === item.id"
        :aria-controls="`shop-panel-${item.id}`"
        :tabindex="tab === item.id ? 0 : -1"
        :class="['shop-tab-btn', { active: tab === item.id }]"
        @click="tab = item.id"
        @keydown="handleTabKeydown($event, idx)"
      >
        {{ item.label }}
      </button>
    </div>

    <!-- Tab 1: Base Avatar + Character Skins -->
    <section
      v-if="tab === 'character_skin'"
      id="shop-panel-character_skin"
      role="tabpanel"
      aria-labelledby="shop-tab-character_skin"
      class="shop-section"
    >
      <div class="shop-section-head">
        <div>
          <h2>免费基础角色</h2>
          <p class="fine">男孩、女孩与中性形象可随时免费切换，与角色皮肤自由搭配，不按性别限制主题。</p>
        </div>
      </div>
      <div class="base-avatar-grid">
        <article
          v-for="base in BASE_AVATARS"
          :key="base.id"
          :class="['shop-card', 'base-avatar-card', { selected: loadout.base_avatar === base.id }]"
        >
          <RewardAvatar :base-avatar="base.id" :skin-id="displayedSkinId" size="md" decorative />
          <div class="shop-card-body">
            <h3>{{ base.name }}</h3>
            <p class="fine">{{ base.description }}</p>
            <div class="shop-card-meta">
              <span class="badge">免费</span>
              <span v-if="loadout.base_avatar === base.id" class="shop-equipped-badge">当前使用</span>
            </div>
            <div class="shop-card-actions">
              <button
                type="button"
                class="text-button"
                :disabled="busy"
                @click="previewAvatar = base.id"
              >
                {{ previewAvatar === base.id ? '预览中' : '预览' }}
              </button>
              <button
                type="button"
                class="secondary"
                :disabled="busy || loadout.base_avatar === base.id"
                @click="selectBaseAvatar(base.id)"
              >
                {{ loadout.base_avatar === base.id ? '使用中' : '切换形象' }}
              </button>
            </div>
          </div>
        </article>
      </div>

      <div class="shop-section-head">
        <div>
          <h2>角色皮肤</h2>
          <p class="fine">穿戴在基础角色之外的原创服装，展示在主页与装扮屋，不占用答题输入区。</p>
        </div>
        <button
          type="button"
          class="secondary"
          :disabled="busy || loadout.character_skin_id === null"
          @click="restoreDefaultSlot('character_skin')"
        >
          恢复默认装扮
        </button>
      </div>

      <p v-if="!skinItems.length" class="muted">暂无可展示的角色皮肤。</p>
      <div v-else class="shop-item-grid">
        <article
          v-for="item in skinItems"
          :key="item.id"
          :class="['shop-card', { selected: isEquipped(item), previewed: isItemPreviewed(item) }]"
        >
          <RewardAvatar :base-avatar="displayedAvatar" :skin-id="item.id" size="md" decorative />
          <div class="shop-card-body">
            <h3>{{ item.name }}</h3>
            <p class="fine">{{ itemDescription(item) }}</p>
            <div class="shop-card-meta">
              <span class="shop-price-tag">{{ item.price === 0 ? '0 钻（免费领取）' : `${item.price} 钻` }}</span>
              <span v-if="isEquipped(item)" class="shop-equipped-badge">穿戴中</span>
              <span v-else-if="ownedSet.has(item.id)" class="badge">已拥有</span>
              <span v-if="!item.enabled && ownedSet.has(item.id)" class="badge inactive">已下架 · 仍可穿戴</span>
            </div>
            <div class="shop-card-actions">
              <button type="button" class="text-button" :disabled="busy" @click="previewItem(item)">
                {{ isItemPreviewed(item) ? '预览中' : '预览' }}
              </button>
              <button
                v-if="ownedSet.has(item.id)"
                type="button"
                class="primary"
                :disabled="busy || isEquipped(item)"
                @click="equipItem(item)"
              >
                {{ isEquipped(item) ? '穿戴中' : '穿戴' }}
              </button>
              <button
                v-else
                type="button"
                class="primary"
                :disabled="busy || !rewardsEnabled || !item.enabled || balance < item.price"
                @click="openRedeemConfirm(item)"
              >
                {{ !rewardsEnabled ? '奖励已暂停' : balance < item.price ? '余额不足' : item.price === 0 ? '0 钻领取' : '兑换' }}
              </button>
            </div>
          </div>
        </article>
      </div>
    </section>

    <!-- Tab 2: Study Panel Themes -->
    <section
      v-else-if="tab === 'study_theme'"
      id="shop-panel-study_theme"
      role="tabpanel"
      aria-labelledby="shop-tab-study_theme"
      class="shop-section"
    >
      <div class="shop-section-head">
        <div>
          <h2>答题面板主题</h2>
          <p class="fine">试穿可查看四周花边和背景图案，输入框保持白底。</p>
        </div>
        <button
          type="button"
          class="secondary"
          :disabled="busy || loadout.study_theme_id === null"
          @click="restoreDefaultSlot('study_theme')"
        >
          恢复默认主题
        </button>
      </div>

      <!-- Live non-charging mini preview of the study panel -->
      <div class="theme-live-preview-wrap" aria-label="答题主题实时预览">
        <p class="fine">实时预览：<strong>{{ equippedThemeName }}</strong>{{ previewThemeId !== undefined ? '（预览中，不扣费）' : '' }}</p>
        <div :class="['panel', 'study-panel', 'theme-preview-stage', previewThemeCssClass]">
          <p class="eyebrow">看中文 · 回忆英文</p>
          <p class="theme-preview-meaning">美好的；精彩的</p>
          <div class="theme-preview-input" aria-hidden="true">wonderful</div>
          <div class="theme-preview-feedback">
            <span class="correct">✓ 回答正确，记得不错！</span>
            <span class="incorrect">× 还没记牢，继续后重输。</span>
          </div>
        </div>
      </div>

      <p v-if="!themeItems.length" class="muted">暂无可展示的答题主题。</p>
      <div v-else class="shop-item-grid">
        <article
          v-for="item in themeItems"
          :key="item.id"
          :class="['shop-card', { selected: isEquipped(item), previewed: isItemPreviewed(item) }]"
        >
          <div :class="['theme-swatch', studyThemeClass(item.id)]" aria-hidden="true">
            <span class="theme-swatch-inner">Aa</span>
          </div>
          <div class="shop-card-body">
            <h3>{{ item.name }}</h3>
            <p class="fine">{{ itemDescription(item) }}</p>
            <div class="shop-card-meta">
              <span class="shop-price-tag">{{ item.price === 0 ? '0 钻（免费领取）' : `${item.price} 钻` }}</span>
              <span v-if="isEquipped(item)" class="shop-equipped-badge">穿戴中</span>
              <span v-else-if="ownedSet.has(item.id)" class="badge">已拥有</span>
              <span v-if="!item.enabled && ownedSet.has(item.id)" class="badge inactive">已下架 · 仍可穿戴</span>
            </div>
            <div class="shop-card-actions">
              <button type="button" class="text-button" :disabled="busy" @click="previewItem(item)">
                {{ isItemPreviewed(item) ? '预览中' : '预览' }}
              </button>
              <button
                v-if="ownedSet.has(item.id)"
                type="button"
                class="primary"
                :disabled="busy || isEquipped(item)"
                @click="equipItem(item)"
              >
                {{ isEquipped(item) ? '穿戴中' : '穿戴' }}
              </button>
              <button
                v-else
                type="button"
                class="primary"
                :disabled="busy || !rewardsEnabled || !item.enabled || balance < item.price"
                @click="openRedeemConfirm(item)"
              >
                {{ !rewardsEnabled ? '奖励已暂停' : balance < item.price ? '余额不足' : item.price === 0 ? '0 钻领取' : '兑换' }}
              </button>
            </div>
          </div>
        </article>
      </div>
    </section>

    <!-- Tab 3: Titles (plain text only) -->
    <section
      v-else-if="tab === 'title'"
      id="shop-panel-title"
      role="tabpanel"
      aria-labelledby="shop-tab-title"
      class="shop-section"
    >
      <div class="shop-section-head">
        <div>
          <h2>称号</h2>
          <p class="fine">佩戴后会展示在主页和装扮屋；已兑换永久拥有，随时可换回默认。</p>
        </div>
        <button
          type="button"
          class="secondary"
          :disabled="busy || loadout.title_id === null"
          @click="restoreDefaultSlot('title')"
        >
          恢复默认（不佩戴）
        </button>
      </div>

      <p v-if="!titleItems.length" class="muted">暂无可展示的称号。</p>
      <div v-else class="shop-item-grid">
        <article
          v-for="item in titleItems"
          :key="item.id"
          :class="['shop-card', { selected: isEquipped(item), previewed: isItemPreviewed(item) }]"
        >
          <div class="title-card-preview">
            <span class="reward-title-pill">{{ item.name }}</span>
          </div>
          <div class="shop-card-body">
            <h3>{{ item.name }}</h3>
            <p class="fine">{{ itemDescription(item) }}</p>
            <div class="shop-card-meta">
              <span class="shop-price-tag">{{ item.price === 0 ? '0 钻（免费领取）' : `${item.price} 钻` }}</span>
              <span v-if="isEquipped(item)" class="shop-equipped-badge">穿戴中</span>
              <span v-else-if="ownedSet.has(item.id)" class="badge">已拥有</span>
              <span v-if="!item.enabled && ownedSet.has(item.id)" class="badge inactive">已下架 · 仍可穿戴</span>
            </div>
            <div class="shop-card-actions">
              <button type="button" class="text-button" :disabled="busy" @click="previewItem(item)">
                {{ isItemPreviewed(item) ? '预览中' : '预览' }}
              </button>
              <button
                v-if="ownedSet.has(item.id)"
                type="button"
                class="primary"
                :disabled="busy || isEquipped(item)"
                @click="equipItem(item)"
              >
                {{ isEquipped(item) ? '穿戴中' : '穿戴' }}
              </button>
              <button
                v-else
                type="button"
                class="primary"
                :disabled="busy || !rewardsEnabled || !item.enabled || balance < item.price"
                @click="openRedeemConfirm(item)"
              >
                {{ !rewardsEnabled ? '奖励已暂停' : balance < item.price ? '余额不足' : item.price === 0 ? '0 钻领取' : '兑换' }}
              </button>
            </div>
          </div>
        </article>
      </div>
    </section>

    <!-- Tab 4: Cursor-paginated Ledger -->
    <section
      v-else
      id="shop-panel-ledger"
      role="tabpanel"
      aria-labelledby="shop-tab-ledger"
      class="shop-section"
    >
      <div class="shop-section-head">
        <div>
          <h2>钻石流水</h2>
          <p class="fine">记录每次轮次结算与装扮兑换，时间按当前设备本地时间显示。</p>
        </div>
        <button type="button" class="secondary" :disabled="ledgerLoading" @click="loadLedger(true)">刷新流水</button>
      </div>

      <p v-if="ledgerError" class="message error" role="alert">{{ ledgerError }}</p>
      <p v-if="ledgerLoading && !ledger.length" role="status">正在加载钻石流水…</p>
      <p v-else-if="ledgerLoaded && !ledger.length" class="muted">暂无钻石收支记录，完成一轮学习就能赚取钻石。</p>

      <div v-else-if="ledger.length" class="table-scroll" role="region" aria-label="钻石流水记录" tabindex="0">
        <table>
          <thead>
            <tr>
              <th scope="col">时间（本地）</th>
              <th scope="col">说明</th>
              <th scope="col">变动</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="entry in ledger" :key="entry.id">
              <td>{{ formatLocalTime(entry.created_at) }}</td>
              <td>{{ formatLedgerReason(entry) }}</td>
              <td :class="entry.delta >= 0 ? 'ledger-plus' : 'ledger-minus'">
                {{ entry.delta >= 0 ? `+${entry.delta}` : entry.delta }} 钻
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="ledgerCursor !== null" class="shop-ledger-more">
        <button type="button" class="secondary" :disabled="ledgerLoading" @click="loadLedger(false)">
          {{ ledgerLoading ? '正在加载…' : '加载更多' }}
        </button>
      </div>
    </section>

    <!-- Redemption Confirmation Dialog -->
    <div
      v-if="confirmState"
      class="shop-dialog-backdrop"
      role="presentation"
      @click.self="closeConfirm"
    >
      <div
        class="panel shop-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="redeem-dialog-title"
      >
        <h2 id="redeem-dialog-title">确认兑换装扮</h2>
        <div v-if="confirmState.staleMessage" class="message error" role="alert">
          {{ confirmState.staleMessage }}
        </div>
        <div v-else-if="error" class="message error" role="alert">
          {{ error }}
        </div>
        <dl class="shop-confirm-details">
          <div>
            <dt>商品名称</dt>
            <dd>{{ confirmState.item.name }}</dd>
          </div>
          <div>
            <dt>分类</dt>
            <dd>{{ categoryLabel(confirmState.item.category) }}</dd>
          </div>
          <div>
            <dt>兑换价格</dt>
            <dd>
              <strong>{{ confirmState.expectedPrice }} 钻</strong>
              <span v-if="confirmState.expectedPrice === 0" class="fine">（免费领取，仍需确认并记录所有权）</span>
            </dd>
          </div>
          <div>
            <dt>当前余额</dt>
            <dd>{{ balance }} 钻</dd>
          </div>
          <div>
            <dt>兑换后余额</dt>
            <dd :class="postRedeemBalance < 0 ? 'incorrect' : 'correct'">
              <strong>{{ postRedeemBalance }} 钻</strong>
              <span v-if="postRedeemBalance < 0" class="fine">（余额不足，无法兑换）</span>
            </dd>
          </div>
        </dl>
        <p class="fine">已兑换的装扮永久拥有，可随时切换穿戴或恢复默认；兑换不恢复当日钻石上限额度。</p>
        <div class="shop-dialog-actions">
          <button type="button" class="secondary" :disabled="busy" @click="closeConfirm">取消</button>
          <button
            ref="confirmButton"
            type="button"
            class="primary"
            :disabled="!canConfirmRedeem"
            @click="confirmRedeem"
          >
            {{ busy ? '正在兑换…' : confirmState.priceChangedFrom !== null ? `按新价 ${confirmState.expectedPrice} 钻确认兑换` : confirmState.expectedPrice === 0 ? '确认 0 钻领取' : `确认支付 ${confirmState.expectedPrice} 钻` }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
