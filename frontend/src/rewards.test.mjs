import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { ref } from 'vue'
import ts from 'typescript'

const moduleUrl = code =>
  `data:text/javascript;base64,${Buffer.from(
    ts.transpileModule(code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText,
  ).toString('base64')}`

const rewardsDataSource = await readFile(new URL('./rewardsData.ts', import.meta.url), 'utf8')
const rewardsDataUrl = moduleUrl(rewardsDataSource)
const rewardsData = await import(rewardsDataUrl)

const avatarSource = await readFile(new URL('./RewardAvatar.vue', import.meta.url), 'utf8')
const shopSource = await readFile(new URL('./DressupShop.vue', import.meta.url), 'utf8')
const adminSource = await readFile(new URL('./AdminRewardsPanel.vue', import.meta.url), 'utf8')
const cssSource = await readFile(new URL('./rewards.css', import.meta.url), 'utf8')

// 1. Asset registry, fixed IDs, and validation helpers
assert.deepEqual(
  rewardsData.BASE_AVATARS.map(a => a.id),
  ['boy', 'girl', 'neutral'],
  '免费基础角色固定为 boy/girl/neutral',
)
assert.equal(rewardsData.normalizeBaseAvatar('boy'), 'boy')
assert.equal(rewardsData.normalizeBaseAvatar('evil-url'), 'neutral')

const expectedThemes = [
  'bow-tea-party',
  'rainbow-meadow',
  'muddy-boots',
  'pixel-arena',
  'island-ops',
  'star-scouts',
]
for (const id of expectedThemes) {
  assert.equal(rewardsData.studyThemeClass(id), `study-theme-${id}`)
  const rule = cssSource.split(`.study-theme-${id} {`)[1]?.split('}')[0]
  for (const layer of ['trim', 'paper']) {
    const asset = rule?.match(new RegExp(`--${layer}: url\\('([^']+)'\\)`))?.[1]
    assert.ok(asset?.startsWith('./themes/'), `${id} 缺少本地图案 ${layer}`)
    const svg = await readFile(new URL(asset, import.meta.url), 'utf8')
    assert.match(svg, /^<svg /)
    assert.doesNotMatch(svg, /<script|href="(?!#)/i)
  }
}
assert.equal(rewardsData.studyThemeClass('https://evil.example/a.css'), '')
assert.equal(rewardsData.studyThemeClass('<script>'), '')
assert.equal(rewardsData.studyThemeClass(null), '')

assert.equal(rewardsData.getCharacterSkinAsset('rainy-postman')?.visualKey, 'rain_postman')
assert.equal(rewardsData.getCharacterSkinAsset('star-navigator')?.visualKey, 'star_navigator')
assert.equal(rewardsData.getCharacterSkinAsset('unknown'), null)

assert.equal(rewardsData.validateBoundedInteger(0, 0, 100, '单题'), 0)
assert.equal(rewardsData.validateBoundedInteger(100, 0, 100, '单题'), 100)
assert.throws(() => rewardsData.validateBoundedInteger(-1, 0, 100, '单题'))
assert.throws(() => rewardsData.validateBoundedInteger(101, 0, 100, '单题'))
assert.throws(() => rewardsData.validateBoundedInteger(1.5, 0, 100, '单题'))

assert.equal(rewardsData.validateCustomTitleName('  单词小能手  '), '单词小能手')
assert.throws(() => rewardsData.validateCustomTitleName('   '))
assert.throws(() => rewardsData.validateCustomTitleName('a'.repeat(25)))
assert.throws(() => rewardsData.validateCustomTitleName('第一行\n第二行'))

assert.deepEqual(
  rewardsData.parseStalePriceError({
    detail: { code: 'price_changed', msg: '商品价格已更新为 90 钻，请重新确认', current_price: 90 },
  }),
  { currentPrice: 90, message: '商品价格已更新为 90 钻，请重新确认' },
)
assert.equal(rewardsData.parseStalePriceError({ detail: '余额不足' }), null)

// 2. DressupShop.vue behavioral checks (real component script)
const shopScript = shopSource
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
  .replace('computed, nextTick, onBeforeUnmount, onMounted, ref, watch', 'computed, nextTick, ref, watch')
  .replace("from 'vue'", `from '${import.meta.resolve('vue')}'`)
  .replace("import RewardAvatar from './RewardAvatar.vue'", '')
  .replace("from './rewardsData'", `from '${rewardsDataUrl}'`)

const baseCatalog = () => [
  { id: 'rainy-postman', category: 'character_skin', name: '雨天邮差', price: 60, enabled: true, is_custom: false, owned: false },
  { id: 'star-navigator', category: 'character_skin', name: '星空领航员', price: 100, enabled: false, is_custom: false, owned: true },
  { id: 'bow-tea-party', category: 'study_theme', name: '蝴蝶结茶会', price: 80, enabled: true, is_custom: false, owned: false },
  { id: 'island-ops', category: 'study_theme', name: '海岛行动', price: 120, enabled: false, is_custom: false, owned: false },
  { id: 'title-explorer', category: 'title', name: '单词探险家', price: 0, enabled: true, is_custom: false, owned: false },
  { id: 'title-spelling-master', category: 'title', name: '拼写大师', price: 150, enabled: true, is_custom: false, owned: false },
]

const shopStateRef = ref({
  enabled: true,
  balance: 100,
  earned_today: 20,
  daily_cap: 120,
  catalog: baseCatalog(),
  owned_ids: ['star-navigator'],
  loadout: {
    base_avatar: 'neutral',
    title_id: null,
    study_theme_id: null,
    character_skin_id: null,
  },
})

const shopCalls = []
let shopHandler = async () => ({})
const shopEmitted = []

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
}
globalThis.__shopStateRef = shopStateRef
globalThis.__shopRequest = (path, method = 'GET', body) => {
  shopCalls.push({ path, method, body })
  return shopHandler(path, method, body)
}
globalThis.__shopEmit = (event, payload) => {
  shopEmitted.push({ event, payload })
  if (event === 'updated') shopStateRef.value = payload
}

const shop = await import(
  moduleUrl(`
const __props = {
  get rewards() { return globalThis.__shopStateRef.value },
  username: 'xiaoming',
  request: (path, method, body) => globalThis.__shopRequest(path, method, body),
};
const defineProps = () => __props;
const defineEmits = () => (event, payload) => globalThis.__shopEmit(event, payload);
const onMounted = () => {};
const onBeforeUnmount = () => {};
${shopScript}
export {
  tab, busy, error, notice,
  previewAvatar, previewSkinId, previewThemeId, previewTitleId,
  displayedAvatar, displayedSkinId, displayedThemeId, displayedTitleId, isPreviewing,
  skinItems, themeItems, titleItems,
  confirmState, postRedeemBalance, canConfirmRedeem,
  previewItem, clearPreview, openRedeemConfirm, closeConfirm, confirmRedeem,
  selectBaseAvatar, equipItem, restoreDefaultSlot,
  ledger, ledgerCursor, loadLedger,
};
`),
)

// Delisted owned item visible; delisted unowned item hidden
assert.deepEqual(
  shop.skinItems.value.map(i => i.id),
  ['rainy-postman', 'star-navigator'],
  '已拥有的下架商品仍可见',
)
assert.deepEqual(
  shop.themeItems.value.map(i => i.id),
  ['bow-tea-party'],
  '未拥有的下架商品不展示在商城中',
)

// Live preview is non-charging (zero API calls)
const callsBeforePreview = shopCalls.length
shop.previewItem(baseCatalog()[0])
shop.previewItem(baseCatalog()[2])
shop.previewItem(baseCatalog()[4])
assert.equal(shop.isPreviewing.value, true)
assert.equal(shop.displayedSkinId.value, 'rainy-postman')
assert.equal(shop.displayedThemeId.value, 'bow-tea-party')
assert.equal(shop.displayedTitleId.value, 'title-explorer')
assert.equal(shopCalls.length, callsBeforePreview, '预览绝不发起扣费请求')
shop.clearPreview()
assert.equal(shop.isPreviewing.value, false)

// Confirm dialog shows exact before/after balance; normal redeem updates state
const postman = shopStateRef.value.catalog[0]
shop.openRedeemConfirm(postman)
assert.equal(shop.confirmState.value.expectedPrice, 60)
assert.equal(shop.postRedeemBalance.value, 40, '确认对话框正确计算兑换后余额 100 - 60 = 40')
assert.equal(shop.canConfirmRedeem.value, true)

shopHandler = async (path, method, body) => {
  if (path === '/rewards/redeem' && method === 'POST') {
    assert.deepEqual(body, { item_id: 'rainy-postman', expected_price: 60 })
    return { ok: true, already_owned: false, charged: 60, balance: 40, item_id: 'rainy-postman' }
  }
  if (path === '/rewards') {
    return {
      ...shopStateRef.value,
      balance: 40,
      owned_ids: ['star-navigator', 'rainy-postman'],
    }
  }
  throw new Error(`Unexpected shop call ${method} ${path}`)
}
await shop.confirmRedeem()
assert.equal(shop.confirmState.value, null)
assert.equal(shopStateRef.value.balance, 40)
assert.ok(shopStateRef.value.owned_ids.includes('rainy-postman'))

// Stale price rejection: never auto-charges; updates price and requires explicit re-confirmation
shopStateRef.value = {
  ...shopStateRef.value,
  balance: 100,
}
const teaTheme = shopStateRef.value.catalog.find(i => i.id === 'bow-tea-party')
shop.openRedeemConfirm(teaTheme)
assert.equal(shop.postRedeemBalance.value, 20)
let redeemAttempts = 0
shopHandler = async (path, method, body) => {
  if (path === '/rewards/redeem' && method === 'POST') {
    redeemAttempts++
    if (body.expected_price === 80) {
      const err = new Error('商品价格已更新为 95 钻，请重新确认')
      err.status = 409
      err.data = { detail: { code: 'price_changed', msg: '商品价格已更新为 95 钻，请重新确认', current_price: 95 } }
      throw err
    }
    assert.equal(body.expected_price, 95)
    return { ok: true, already_owned: false, charged: 95, balance: 5, item_id: 'bow-tea-party' }
  }
  if (path === '/rewards') {
    return {
      ...shopStateRef.value,
      balance: redeemAttempts >= 2 ? 5 : 100,
      owned_ids: redeemAttempts >= 2 ? [...shopStateRef.value.owned_ids, 'bow-tea-party'] : shopStateRef.value.owned_ids,
      catalog: shopStateRef.value.catalog.map(c => (c.id === 'bow-tea-party' ? { ...c, price: 95 } : c)),
    }
  }
  throw new Error(`Unexpected shop call ${method} ${path}`)
}
await shop.confirmRedeem()
assert.equal(redeemAttempts, 1, '价格变更后绝不自动按新价扣费')
assert.ok(shop.confirmState.value, '价格变更后对话框保持打开等待重新确认')
assert.equal(shop.confirmState.value.expectedPrice, 95)
assert.equal(shop.postRedeemBalance.value, 5)
assert.match(shop.confirmState.value.staleMessage, /80.*95/)
// Explicit re-confirm succeeds at 95
await shop.confirmRedeem()
assert.equal(redeemAttempts, 2)
assert.equal(shop.confirmState.value, null)
assert.equal(shopStateRef.value.balance, 5)

// 0-price item still requires confirm dialog and works even with 0 balance
shopStateRef.value = { ...shopStateRef.value, balance: 0 }
const freeTitle = shopStateRef.value.catalog.find(i => i.id === 'title-explorer')
shop.openRedeemConfirm(freeTitle)
assert.equal(shop.confirmState.value.expectedPrice, 0)
assert.equal(shop.postRedeemBalance.value, 0)
assert.equal(shop.canConfirmRedeem.value, true, '0 价商品余额为 0 也可确认领取')
shopHandler = async (path, method, body) => {
  if (path === '/rewards/redeem') {
    assert.deepEqual(body, { item_id: 'title-explorer', expected_price: 0 })
    return { ok: true, already_owned: false, charged: 0, balance: 0, item_id: 'title-explorer' }
  }
  if (path === '/rewards') {
    return { ...shopStateRef.value, owned_ids: [...shopStateRef.value.owned_ids, 'title-explorer'] }
  }
  throw new Error(`Unexpected shop call ${method} ${path}`)
}
await shop.confirmRedeem()
assert.equal(shop.confirmState.value, null)
assert.match(shop.notice.value, /免费领取/)

// Non-stale 409 error inside confirm dialog (e.g. item delisted right before confirm)
shopStateRef.value = { ...shopStateRef.value, balance: 200, enabled: true }
const masterTitle = shopStateRef.value.catalog.find(i => i.id === 'title-spelling-master')
shop.openRedeemConfirm(masterTitle)
assert.equal(shop.canConfirmRedeem.value, true)
shopHandler = async (path, method) => {
  if (path === '/rewards/redeem' && method === 'POST') {
    const err = new Error('该商品已下架，暂不可兑换')
    err.status = 409
    err.data = { detail: '该商品已下架，暂不可兑换' }
    throw err
  }
  if (path === '/rewards') {
    return {
      ...shopStateRef.value,
      catalog: shopStateRef.value.catalog.filter(c => c.id !== 'title-spelling-master'),
    }
  }
  throw new Error(`Unexpected shop call ${method} ${path}`)
}
await shop.confirmRedeem()
assert.match(shop.error.value, /已下架/)
assert.ok(shop.confirmState.value, '错误发生时弹窗保持打开以便展示错误')
assert.equal(shop.confirmState.value.item.enabled, false, '409 刷新后立即同步下架状态')
assert.equal(shop.canConfirmRedeem.value, false, '下架后立即禁用确认按钮')
shop.closeConfirm()
// Restore masterTitle in catalog for subsequent disabled-mode test
shopStateRef.value = {
  ...shopStateRef.value,
  catalog: [...shopStateRef.value.catalog, masterTitle],
}

// Unauthorized loadout rejection surfaces error and does not mutate loadout
const unownedTitle = shopStateRef.value.catalog.find(i => i.id === 'title-spelling-master')
shopHandler = async (path, method) => {
  assert.equal(path, '/rewards/loadout')
  assert.equal(method, 'PATCH')
  const err = new Error('尚未拥有该装扮，无法穿戴')
  err.status = 403
  throw err
}
await shop.equipItem(unownedTitle)
assert.match(shop.error.value, /尚未拥有/)
assert.equal(shopStateRef.value.loadout.title_id, null)

// Delisted owned item remains equippable even when rewards are globally disabled
shopStateRef.value = { ...shopStateRef.value, enabled: false, balance: 200 }
const delistedOwned = shopStateRef.value.catalog.find(i => i.id === 'star-navigator')
shopHandler = async (path, method, body) => {
  assert.equal(path, '/rewards/loadout')
  assert.equal(method, 'PATCH')
  assert.deepEqual(body, { character_skin_id: 'star-navigator' })
  return { ...shopStateRef.value.loadout, character_skin_id: 'star-navigator' }
}
await shop.equipItem(delistedOwned)
assert.equal(shopStateRef.value.loadout.character_skin_id, 'star-navigator')

// Global disabled blocks new redemptions without calling backend
const callsBeforeDisabledRedeem = shopCalls.length
shop.openRedeemConfirm(unownedTitle)
assert.equal(shop.canConfirmRedeem.value, false, '奖励关闭时禁止新兑换')
await shop.confirmRedeem()
assert.equal(shopCalls.length, callsBeforeDisabledRedeem, '奖励关闭时确认兑换不会发请求')
shop.closeConfirm()

// Free base avatar switch + restore default slot + cursor-paginated ledger still work when disabled
shopHandler = async (path, method, body) => {
  if (path === '/rewards/loadout' && method === 'PATCH') {
    return { ...shopStateRef.value.loadout, ...body }
  }
  if (path.startsWith('/rewards/ledger')) {
    if (path.includes('cursor=10')) {
      return { items: [{ id: 9, kind: 'redeem', delta: -60, note: '兑换「雨天邮差」', created_at: 1700000000 }], next_cursor: null }
    }
    return { items: [{ id: 10, kind: 'round_reward', delta: 36, note: '第 1 轮学习结算', created_at: 1700000100 }], next_cursor: 10 }
  }
  throw new Error(`Unexpected shop call ${method} ${path}`)
}
await shop.selectBaseAvatar('girl')
assert.equal(shopStateRef.value.loadout.base_avatar, 'girl')
await shop.restoreDefaultSlot('character_skin')
assert.equal(shopStateRef.value.loadout.character_skin_id, null)
await shop.loadLedger(true)
assert.equal(shop.ledger.value.length, 1)
assert.equal(shop.ledgerCursor.value, 10)
await shop.loadLedger(false)
assert.equal(shop.ledger.value.length, 2)
assert.equal(shop.ledgerCursor.value, null)

// 3. AdminRewardsPanel.vue behavioral checks
const adminScript = adminSource
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
  .replace('computed, onBeforeUnmount, onMounted, ref', 'computed, ref')
  .replace("from 'vue'", `from '${import.meta.resolve('vue')}'`)
  .replace("from './rewardsData'", `from '${rewardsDataUrl}'`)

const adminCalls = []
let adminHandler = async () => ({})
globalThis.__adminRequest = (path, method = 'GET', body) => {
  adminCalls.push({ path, method, body })
  return adminHandler(path, method, body)
}
const admin = await import(
  moduleUrl(`
const defineProps = () => ({ request: (path, method, body) => globalThis.__adminRequest(path, method, body) });
const defineEmits = () => () => {};
const onMounted = () => {};
const onBeforeUnmount = () => {};
${adminScript}
export {
  config, catalog, children, round1, round2, round3, combo5, combo10, combo15, dailyCap,
  confirmDisable, itemDrafts, newTitleName, newTitlePrice,
  selectedChildId, childLedger, childLedgerCursor, error, notice,
  loadOverview, requestToggleEnabled, applyEnabledState, saveConfig, saveCatalogItem, createCustomTitle, openChildLedger,
};
`),
)

const makeOverview = (enabled = true) => ({
  config: {
    enabled,
    generation: 2,
    round1_points: 3,
    round2_points: 2,
    round3_points: 1,
    combo5_bonus: 2,
    combo10_bonus: 4,
    combo15_bonus: 6,
    daily_cap: 120,
  },
  catalog: [
    { id: 'title-explorer', category: 'title', name: '单词探险家', price: 60, enabled: true, is_custom: false },
    { id: 'rainy-postman', category: 'character_skin', name: '雨天邮差', price: 60, enabled: true, is_custom: false },
  ],
  children: [{ id: 2, username: 'kid1', is_active: true, balance: 85, earned_today: 20 }],
})

adminHandler = async () => makeOverview(true)
await admin.loadOverview()
assert.equal(admin.config.value.enabled, true)
assert.equal(admin.confirmDisable.value, false)

// Disabling requires confirmation warning first (no API call on first click)
const callsBeforeToggle = adminCalls.length
admin.requestToggleEnabled()
assert.equal(admin.confirmDisable.value, true, '关闭前必须先弹出确认提示')
assert.equal(adminCalls.length, callsBeforeToggle, '未确认前不得发送关闭请求')
assert.ok(adminSource.includes('DISABLE_REWARDS_WARNING'))
assert.equal(rewardsData.DISABLE_REWARDS_WARNING, '进行中的学习任务将不再计奖')

// Confirming disable sends PUT /admin/rewards/config with enabled=false
adminHandler = async (path, method, body) => {
  if (path === '/admin/rewards/config' && method === 'PUT') {
    assert.equal(body.enabled, false)
    return { ...makeOverview(false).config }
  }
  return makeOverview(false)
}
await admin.applyEnabledState(false)
assert.equal(admin.confirmDisable.value, false)
assert.equal(admin.config.value.enabled, false)

// Bounded integer validation rejects out-of-range inputs before network call
const callsBeforeInvalid = adminCalls.length
admin.dailyCap.value = 10001
await admin.saveConfig()
assert.equal(adminCalls.length, callsBeforeInvalid)
assert.match(admin.error.value, /0 到 10000/)
admin.dailyCap.value = 120
admin.round1.value = -5
await admin.saveConfig()
assert.equal(adminCalls.length, callsBeforeInvalid)
assert.match(admin.error.value, /0 到 100/)
admin.round1.value = 3

// Non-title catalog update never sends `name`; title update sends trimmed `name`
let lastPatchBody = null
adminHandler = async (path, method, body) => {
  if (method === 'PATCH') {
    lastPatchBody = { path, body }
    return {}
  }
  return makeOverview(false)
}
admin.itemDrafts.value['rainy-postman'].price = 75
await admin.saveCatalogItem(admin.catalog.value[1])
assert.deepEqual(lastPatchBody, { path: '/admin/rewards/catalog/rainy-postman', body: { price: 75, enabled: true } })

admin.itemDrafts.value['title-explorer'].name = '  词汇勇士  '
await admin.saveCatalogItem(admin.catalog.value[0])
assert.deepEqual(lastPatchBody, {
  path: '/admin/rewards/catalog/title-explorer',
  body: { price: 60, enabled: true, name: '词汇勇士' },
})

// Child ledger read-only inspection
adminHandler = async path => {
  assert.ok(path.startsWith('/admin/rewards/users/2/ledger'))
  return { items: [{ id: 1, kind: 'round_reward', delta: 30, note: '第 1 轮学习结算', created_at: 1700000000 }], next_cursor: null }
}
await admin.openChildLedger(2, true)
assert.equal(admin.childLedger.value.length, 1)

// 4. Static security, accessibility, contrast, and asset provenance checks
for (const [name, src] of [
  ['RewardAvatar.vue', avatarSource],
  ['DressupShop.vue', shopSource],
  ['AdminRewardsPanel.vue', adminSource],
]) {
  assert.doesNotMatch(src, /\bv-html\b/, `${name} 禁止使用 v-html`)
  assert.doesNotMatch(src, /https?:\/\//i, `${name} 禁止外链素材 URL`)
}
const cssWithoutSvgXmlns = cssSource.replace(/xmlns='http:\/\/www\.w3\.org\/2000\/svg'/g, '')
assert.doesNotMatch(cssWithoutSvgXmlns, /https?:\/\//i, 'rewards.css 禁止外链素材 URL')
assert.doesNotMatch(cssSource, /url\(\s*['"]?\s*https?:\/\//i, 'rewards.css 禁止外链 url()')
assert.doesNotMatch(cssSource, /\b(gun|rifle|weapon|bullet|blood|kill|skull)\b/i, '主题样式不含武器或击杀元素')
assert.match(rewardsDataSource, /license|original/i, 'rewardsData.ts 记录原创素材来源与许可')
assert.match(avatarSource, /license|original/i, 'RewardAvatar.vue 记录原创素材来源与许可')
assert.match(shopSource, /role="tablist"/)
assert.match(shopSource, /role="dialog"/)
assert.match(shopSource, /aria-modal="true"/)
assert.match(shopSource, /v-else-if="error" class="message error" role="alert"/)
assert.match(shopSource, /ArrowRight/)
assert.match(cssSource, /min-height:\s*44px/)
assert.match(cssSource, /pointer-events:\s*none/)

// Contrast ratio check for themed study panel foreground (#1f3347) on white (#ffffff)
function relativeLuminance(hex) {
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
  const [r, g, b] = rgb.map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (relativeLuminance('#ffffff') + 0.05) / (relativeLuminance('#1f3347') + 0.05)
assert.ok(contrast >= 10, `答题主题正文对比度须高（实测 ${contrast.toFixed(2)}:1）`)

// 5. App.vue & main.ts Phase 4 integration checks
const mainTs = await readFile(new URL('./main.ts', import.meta.url), 'utf8')
const appSource = await readFile(new URL('./App.vue', import.meta.url), 'utf8')
assert.match(mainTs, /import '\.\/rewards\.css'/, 'main.ts 必须引入 rewards.css')
assert.match(appSource, /<RewardAvatar\b/, '主页展示 RewardAvatar')
assert.match(appSource, /<DressupShop\b/, '接入装扮屋视图')
assert.match(appSource, /<AdminRewardsPanel\b/, '家长家庭管理页接入奖励后台')
assert.match(appSource, /钻石余额、流水与装扮物品/, '整库恢复警告明确提示钻石余额、流水与装扮物品将回滚')
assert.doesNotMatch(appSource, /\bv-html\b/, 'App.vue 不得使用 v-html 渲染称号')

const studyBlock = appSource.match(/<main v-else-if="session" class="study-layout">[\s\S]*?<\/main>/)[0]
assert.doesNotMatch(studyBlock, /装扮屋/, '答题中不显示商城入口')
assert.doesNotMatch(studyBlock, /RewardAvatar/, '角色不占用答题输入区')

const utilsUrl = moduleUrl(await readFile(new URL('./utils.ts', import.meta.url), 'utf8'))
const comboAudioUrl = moduleUrl(await readFile(new URL('./comboAudio.ts', import.meta.url), 'utf8'))
const appScript = appSource
  .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
  .replace('nextTick, onMounted,', 'nextTick,')
  .replace(', onUnmounted }', ' }')
  .replace('import.meta.env.BASE_URL', "'/'")
  .replace("from 'vue'", `from '${import.meta.resolve('vue')}'`)
  .replace("from './utils'", `from '${utilsUrl}'`)
  .replace("from './comboAudio'", `from '${comboAudioUrl}'`)
  .replace(/^import .+ from '\.\/[^']+\.vue'\s*$/gm, '')

const appState = await import(
  moduleUrl(`
const onMounted = () => {};
const onUnmounted = () => {};
${appScript}
export {
  api, user, page, rewardsState, activeStudyTheme, studyThemeClass,
  homeBaseAvatar, homeCharacterSkin, diamondBalance, equippedTitleName,
  applyRewardsState, refreshRewards, openShop,
};
`),
)

appState.user.value = { id: 2, username: 'kid', role: 'child' }
globalThis.fetch = async url => {
  if (url.endsWith('/rewards')) {
    return Response.json({
      enabled: true,
      balance: 145,
      earned_today: 45,
      daily_cap: 120,
      catalog: [
        { id: 'title-explorer', category: 'title', name: '单词探险家', price: 60, enabled: true, owned: true },
        { id: 'bow-tea-party', category: 'study_theme', name: '蝴蝶结茶会', price: 80, enabled: true, owned: true },
        { id: 'rainy-postman', category: 'character_skin', name: '雨天邮差', price: 60, enabled: true, owned: true },
      ],
      owned_ids: ['title-explorer', 'bow-tea-party', 'rainy-postman'],
      loadout: {
        base_avatar: 'boy',
        title_id: 'title-explorer',
        study_theme_id: 'bow-tea-party',
        character_skin_id: 'rainy-postman',
      },
    })
  }
  if (url.endsWith('/rewards/redeem')) {
    return Response.json(
      { detail: { code: 'price_changed', msg: '商品价格已更新为 90 钻，请重新确认', current_price: 90 } },
      { status: 409 },
    )
  }
  throw new Error(`Unexpected app fetch: ${url}`)
}

await appState.openShop()
assert.equal(appState.page.value, 'shop')
assert.equal(appState.diamondBalance.value, 145)
assert.equal(appState.homeBaseAvatar.value, 'boy')
assert.equal(appState.homeCharacterSkin.value, 'rainy-postman')
assert.equal(appState.equippedTitleName.value, '单词探险家')
assert.equal(appState.activeStudyTheme.value, 'bow-tea-party')
assert.equal(appState.studyThemeClass.value, 'study-theme-bow-tea-party')

// api() preserves structured error payload for 409 stale-price dialog
let caught = null
try {
  await appState.api('/rewards/redeem', 'POST', { item_id: 'bow-tea-party', expected_price: 80 })
} catch (err) {
  caught = err
}
assert.equal(caught?.status, 409)
assert.equal(caught?.data?.detail?.code, 'price_changed')
assert.equal(caught?.data?.detail?.current_price, 90)

console.log('rewards Phase 4 checks passed (assets, shop, stale-price, 0-price, loadout, disabled, admin, contrast, App integration)')
