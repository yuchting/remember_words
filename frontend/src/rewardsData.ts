/**
 * Rewards & Dress-up local asset registry and shared types (Phase 4).
 *
 * Asset source & license metadata:
 * - All base avatars (`boy`, `girl`, `neutral`), paid character skin SVG layers
 *   (`rainy-postman`, `star-navigator`), and study panel theme CSS/SVG corner motifs
 *   (`bow-tea-party`, `rainbow-meadow`, `muddy-boots`, `pixel-arena`, `island-ops`,
 *   `star-scouts`) in this repository are 100% original artwork created specifically
 *   for the `remember_words` project.
 * - License: Same license as this repository (original project work; no external
 *   URLs, no user uploads, no copyrighted characters, logos, palettes, or audio).
 * - Fixed IDs only: arbitrary URLs, HTML, CSS, or SVG uploads are never accepted.
 */

export type BaseAvatarId = 'boy' | 'girl' | 'neutral'
export type RewardCategory = 'title' | 'study_theme' | 'character_skin'

export type CatalogItem = {
  id: string
  category: RewardCategory
  name: string
  price: number
  enabled: boolean
  is_custom?: boolean
  sort_order?: number
  owned?: boolean
  owner_count?: number
}

export type RewardLoadout = {
  base_avatar: BaseAvatarId
  title_id: string | null
  study_theme_id: string | null
  character_skin_id: string | null
}

export type RewardsConfigPublic = {
  enabled: boolean
  round1_points: number
  round2_points: number
  round3_points: number
  combo5_bonus: number
  combo10_bonus: number
  combo15_bonus: number
  daily_cap: number
}

export type RewardsState = {
  enabled: boolean
  balance: number
  earned_today: number
  daily_cap: number
  local_day?: string
  base_avatars?: BaseAvatarId[]
  config?: RewardsConfigPublic
  catalog: CatalogItem[]
  owned_ids: string[]
  loadout: RewardLoadout
}

export type RedeemResponse = {
  ok: boolean
  already_owned: boolean
  charged: number
  balance: number
  item_id: string
}

export type LedgerEntry = {
  id: number
  kind: 'round_reward' | 'redeem' | string
  delta: number
  ref_id?: string | null
  note?: string | null
  created_at: number
}

export type LedgerPage = {
  balance?: number
  earned_today?: number
  items: LedgerEntry[]
  next_cursor: number | null
}

export type AdminRewardsConfig = RewardsConfigPublic & {
  generation: number
  updated_at?: number | null
}

export type AdminChildBalance = {
  id: number
  username: string
  is_active: boolean | number
  balance: number
  earned_today: number
  owned_count?: number
  loadout?: RewardLoadout
}

export type AdminRewardsOverview = {
  config: AdminRewardsConfig
  catalog: CatalogItem[]
  children: AdminChildBalance[]
  local_day?: string
}

export type BaseAvatarAsset = {
  id: BaseAvatarId
  name: string
  description: string
  hairColor: string
  accentColor: string
}

export type CharacterSkinAsset = {
  id: string
  visualKey: 'rain_postman' | 'star_navigator'
  fallbackName: string
  description: string
  badgeColor: string
}

export type StudyThemeAsset = {
  id: string
  cssClass: string
  fallbackName: string
  description: string
  accentColor: string
  frameBg: string
}

export const BASE_AVATARS: readonly BaseAvatarAsset[] = [
  {
    id: 'boy',
    name: '阳光男孩',
    description: '免费基础形象 · 圆润短发与活力笑容',
    hairColor: '#3f5268',
    accentColor: '#3aa0d8',
  },
  {
    id: 'girl',
    name: '活力女孩',
    description: '免费基础形象 · 圆润丸子头与明亮笑容',
    hairColor: '#5b4054',
    accentColor: '#e06b95',
  },
  {
    id: 'neutral',
    name: '好奇伙伴',
    description: '免费基础形象 · 蓬松叶芽发型与温和笑容',
    hairColor: '#3a6657',
    accentColor: '#4cb87a',
  },
] as const

export const CHARACTER_SKIN_ASSETS: Readonly<Record<string, CharacterSkinAsset>> = {
  'rainy-postman': {
    id: 'rainy-postman',
    visualKey: 'rain_postman',
    fallbackName: '雨天邮差',
    description: '明黄雨帽、小雨衣与斜挎邮差包，雨天也准时送信。',
    badgeColor: '#f5b82e',
  },
  'star-navigator': {
    id: 'star-navigator',
    visualKey: 'star_navigator',
    fallbackName: '星空领航员',
    description: '星辉护目头盔与银河斗篷，带你在词海航行。',
    badgeColor: '#4868b8',
  },
}

export const STUDY_THEME_ASSETS: Readonly<Record<string, StudyThemeAsset>> = {
  'bow-tea-party': {
    id: 'bow-tea-party',
    cssClass: 'study-theme-bow-tea-party',
    fallbackName: '蝴蝶结茶会',
    description: '粉色蝴蝶结串起奶油花边，格纹桌布上摆着小茶杯。',
    accentColor: '#d96b94',
    frameBg: '#fff3f7',
  },
  'rainbow-meadow': {
    id: 'rainbow-meadow',
    cssClass: 'study-theme-rainbow-meadow',
    fallbackName: '彩虹牧场',
    description: '彩虹和白云围成花边，背景是开满小花的草坡。',
    accentColor: '#3899d6',
    frameBg: '#f0f9ff',
  },
  'muddy-boots': {
    id: 'muddy-boots',
    cssClass: 'study-theme-muddy-boots',
    fallbackName: '泥巴雨靴',
    description: '小黄靴和雨滴绕着框边，背景里散落着泥点和水洼。',
    accentColor: '#d49014',
    frameBg: '#fffbeb',
  },
  'pixel-arena': {
    id: 'pixel-arena',
    cssClass: 'study-theme-pixel-arena',
    fallbackName: '像素训练场',
    description: '像素星星点亮阶梯边框，背景藏着金币和爱心。',
    accentColor: '#2c8a57',
    frameBg: '#eefbf3',
  },
  'island-ops': {
    id: 'island-ops',
    cssClass: 'study-theme-island-ops',
    fallbackName: '海岛行动',
    description: '指南针和椰树小岛围成一圈，沿着海图虚线寻找宝藏。',
    accentColor: '#4f7344',
    frameBg: '#f4f6ee',
  },
  'star-scouts': {
    id: 'star-scouts',
    cssClass: 'study-theme-star-scouts',
    fallbackName: '星际侦察队',
    description: '雷达和环形行星围住星图，点点星光连成星座。',
    accentColor: '#2d5a8a',
    frameBg: '#eef4fb',
  },
}

export const REWARD_LIMITS = {
  roundPointsMin: 0,
  roundPointsMax: 100,
  comboBonusMin: 0,
  comboBonusMax: 100,
  dailyCapMin: 0,
  dailyCapMax: 10000,
  itemPriceMin: 0,
  itemPriceMax: 100000,
  titleMinLength: 1,
  titleMaxLength: 24,
} as const

export const DISABLE_REWARDS_WARNING = '进行中的学习任务将不再计奖'

export function isValidBaseAvatar(id: string | null | undefined): id is BaseAvatarId {
  return id === 'boy' || id === 'girl' || id === 'neutral'
}

export function normalizeBaseAvatar(id: string | null | undefined): BaseAvatarId {
  return isValidBaseAvatar(id) ? id : 'neutral'
}

export function getCharacterSkinAsset(skinId: string | null | undefined): CharacterSkinAsset | null {
  if (!skinId) return null
  return CHARACTER_SKIN_ASSETS[skinId] ?? null
}

export function getStudyThemeAsset(themeId: string | null | undefined): StudyThemeAsset | null {
  if (!themeId) return null
  return STUDY_THEME_ASSETS[themeId] ?? null
}

/**
 * Returns a fixed allowlisted CSS class (`study-theme-<id>`) for the study panel container,
 * or empty string when default / unknown ID.
 */
export function studyThemeClass(themeId: string | null | undefined): string {
  const asset = getStudyThemeAsset(themeId)
  return asset ? asset.cssClass : ''
}

export function categoryLabel(category: RewardCategory): string {
  switch (category) {
    case 'title':
      return '称号'
    case 'study_theme':
      return '答题主题'
    case 'character_skin':
      return '角色皮肤'
  }
}

export function validateBoundedInteger(value: unknown, min: number, max: number, label: string): number {
  const num = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
    throw new Error(`${label}必须是 ${min} 到 ${max} 之间的整数`)
  }
  return num
}

export function validateCustomTitleName(raw: string): string {
  const trimmed = raw.trim()
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('称号名称不能包含换行符')
  }
  const length = Array.from(trimmed).length
  if (length < REWARD_LIMITS.titleMinLength || length > REWARD_LIMITS.titleMaxLength) {
    throw new Error(`称号名称需为 ${REWARD_LIMITS.titleMinLength}–${REWARD_LIMITS.titleMaxLength} 个字符（不含首尾空白）`)
  }
  return trimmed
}

export function formatLedgerReason(entry: LedgerEntry): string {
  if (typeof entry.note === 'string' && entry.note.trim()) {
    return entry.note.trim()
  }
  if (entry.kind === 'round_reward' || entry.kind === 'round_settlement') {
    return '轮次学习结算'
  }
  if (entry.kind === 'redeem' || entry.kind === 'purchase') {
    return '兑换装扮'
  }
  return entry.delta >= 0 ? '获得钻石' : '兑换支出'
}

export function formatLocalTime(epochSeconds: number | null | undefined): string {
  if (epochSeconds === null || epochSeconds === undefined) return '—'
  const date = new Date(epochSeconds * 1000)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('zh-CN')
}

export type StalePriceInfo = {
  currentPrice: number
  message: string
}

/**
 * Inspects a structured API error payload to determine if redemption was rejected
 * due to a stale price (price changed while confirmation dialog was open).
 * Backend contract: 409 { detail: { code: "price_changed", msg: "...", current_price: N } }
 */
export function parseStalePriceError(detail: unknown): StalePriceInfo | null {
  if (!detail || typeof detail !== 'object') return null
  const record = detail as Record<string, unknown>
  const nested = record.detail && typeof record.detail === 'object' ? (record.detail as Record<string, unknown>) : record
  const code = nested.code ?? record.code
  const rawPrice = nested.current_price ?? record.current_price ?? nested.price ?? record.price
  if (
    (code === 'price_changed' || code === 'stale_price' || code === 'PRICE_CHANGED') &&
    typeof rawPrice === 'number' &&
    Number.isInteger(rawPrice) &&
    rawPrice >= 0
  ) {
    const rawMsg = nested.msg ?? nested.message ?? record.msg ?? record.message
    const msg = typeof rawMsg === 'string' && rawMsg.trim()
      ? rawMsg.trim()
      : `商品价格已更新为 ${rawPrice} 钻，请重新确认`
    return { currentPrice: rawPrice, message: msg }
  }
  return null
}

/**
 * Filters catalog items visible to learners in the shop:
 * - Enabled items are always visible.
 * - Delisted items are visible ONLY if the learner already owns them (so they can still equip).
 */
export function visibleShopItems(catalog: CatalogItem[], ownedSet: ReadonlySet<string>, category: RewardCategory): CatalogItem[] {
  return catalog.filter(item => item.category === category && (item.enabled || ownedSet.has(item.id)))
}

export function findEquippedItemName(
  catalog: CatalogItem[],
  itemId: string | null | undefined,
  fallback = '默认',
): string {
  if (!itemId) return fallback
  const found = catalog.find(item => item.id === itemId)
  if (found) return found.name
  const skin = getCharacterSkinAsset(itemId)
  if (skin) return skin.fallbackName
  const theme = getStudyThemeAsset(itemId)
  if (theme) return theme.fallbackName
  return fallback
}
