<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  DISABLE_REWARDS_WARNING,
  REWARD_LIMITS,
  categoryLabel,
  formatLedgerReason,
  formatLocalTime,
  validateBoundedInteger,
  validateCustomTitleName,
  type AdminChildBalance,
  type AdminRewardsConfig,
  type AdminRewardsOverview,
  type CatalogItem,
  type LedgerEntry,
  type LedgerPage,
} from './rewardsData'

type RequestFn = <T>(path: string, method?: string, body?: unknown) => Promise<T>

const props = defineProps<{
  request: RequestFn
}>()

const emit = defineEmits<{
  changed: []
}>()

const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')

const config = ref<AdminRewardsConfig | null>(null)
const catalog = ref<CatalogItem[]>([])
const children = ref<AdminChildBalance[]>([])

// Editable rule form drafts (strings/numbers bound to inputs)
const round1 = ref(3)
const round2 = ref(2)
const round3 = ref(1)
const combo5 = ref(2)
const combo10 = ref(4)
const combo15 = ref(6)
const dailyCap = ref(120)

// Inline confirmation before disabling global rewards
const confirmDisable = ref(false)

// Per-item edit drafts
type ItemDraft = { name: string; price: number; enabled: boolean }
const itemDrafts = ref<Record<string, ItemDraft>>({})

// Create custom title draft
const newTitleName = ref('')
const newTitlePrice = ref(60)

// Read-only child ledger inspection
const selectedChildId = ref<number | null>(null)
const childLedger = ref<LedgerEntry[]>([])
const childLedgerCursor = ref<string | number | null>(null)
const childLedgerLoading = ref(false)
const childLedgerError = ref('')
let childLedgerReqId = 0

const selectedChild = computed(() => children.value.find(c => c.id === selectedChildId.value) ?? null)

function syncDrafts(overview: AdminRewardsOverview) {
  config.value = overview.config
  catalog.value = overview.catalog
  children.value = overview.children
  round1.value = overview.config.round1_points
  round2.value = overview.config.round2_points
  round3.value = overview.config.round3_points
  combo5.value = overview.config.combo5_bonus
  combo10.value = overview.config.combo10_bonus
  combo15.value = overview.config.combo15_bonus
  dailyCap.value = overview.config.daily_cap
  const drafts: Record<string, ItemDraft> = {}
  for (const item of overview.catalog) {
    drafts[item.id] = { name: item.name, price: item.price, enabled: item.enabled }
  }
  itemDrafts.value = drafts
}

async function loadOverview() {
  loading.value = true
  error.value = ''
  try {
    const overview = await props.request<AdminRewardsOverview>('/admin/rewards')
    if (!overview || !overview.config || !Array.isArray(overview.catalog) || !Array.isArray(overview.children)) {
      throw new Error('奖励设置响应格式无效')
    }
    syncDrafts(overview)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '加载奖励设置失败'
  } finally {
    loading.value = false
  }
}

function requestToggleEnabled() {
  if (!config.value || busy.value) return
  error.value = ''
  notice.value = ''
  if (config.value.enabled) {
    // Must warn before disabling: 「进行中的学习任务将不再计奖」
    confirmDisable.value = true
  } else {
    void applyEnabledState(true)
  }
}

async function applyEnabledState(nextEnabled: boolean) {
  if (!config.value || busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await props.request<AdminRewardsConfig>(
      '/admin/rewards/config',
      'PUT',
      {
        enabled: nextEnabled,
        round1_points: config.value.round1_points,
        round2_points: config.value.round2_points,
        round3_points: config.value.round3_points,
        combo5_bonus: config.value.combo5_bonus,
        combo10_bonus: config.value.combo10_bonus,
        combo15_bonus: config.value.combo15_bonus,
        daily_cap: config.value.daily_cap,
      },
    )
    confirmDisable.value = false
    await loadOverview()
    notice.value = nextEnabled
      ? '钻石奖励功能已开启；此后新建的学习任务将按规则计奖。'
      : '钻石奖励功能已关闭；进行中的学习任务将不再计奖，余额与已拥有装扮仍保留。'
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '更新功能开关失败'
  } finally {
    busy.value = false
  }
}

async function saveConfig() {
  if (!config.value || busy.value) return
  error.value = ''
  notice.value = ''
  try {
    const r1 = validateBoundedInteger(round1.value, REWARD_LIMITS.roundPointsMin, REWARD_LIMITS.roundPointsMax, '第 1 轮单题奖励')
    const r2 = validateBoundedInteger(round2.value, REWARD_LIMITS.roundPointsMin, REWARD_LIMITS.roundPointsMax, '第 2 轮单题奖励')
    const r3 = validateBoundedInteger(round3.value, REWARD_LIMITS.roundPointsMin, REWARD_LIMITS.roundPointsMax, '第 3 轮及以后单题奖励')
    const c5 = validateBoundedInteger(combo5.value, REWARD_LIMITS.comboBonusMin, REWARD_LIMITS.comboBonusMax, '5 连击加成')
    const c10 = validateBoundedInteger(combo10.value, REWARD_LIMITS.comboBonusMin, REWARD_LIMITS.comboBonusMax, '10 连击加成')
    const c15 = validateBoundedInteger(combo15.value, REWARD_LIMITS.comboBonusMin, REWARD_LIMITS.comboBonusMax, '15 连击加成')
    const cap = validateBoundedInteger(dailyCap.value, REWARD_LIMITS.dailyCapMin, REWARD_LIMITS.dailyCapMax, '每日上限')

    busy.value = true
    await props.request<AdminRewardsConfig>(
      '/admin/rewards/config',
      'PUT',
      {
        enabled: config.value.enabled,
        round1_points: r1,
        round2_points: r2,
        round3_points: r3,
        combo5_bonus: c5,
        combo10_bonus: c10,
        combo15_bonus: c15,
        daily_cap: cap,
      },
    )
    await loadOverview()
    notice.value = '奖励数值规则已保存。'
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存奖励规则失败'
  } finally {
    busy.value = false
  }
}

async function saveCatalogItem(item: CatalogItem) {
  const draft = itemDrafts.value[item.id]
  if (!draft || busy.value) return
  error.value = ''
  notice.value = ''
  try {
    const price = validateBoundedInteger(draft.price, REWARD_LIMITS.itemPriceMin, REWARD_LIMITS.itemPriceMax, `「${item.name}」价格`)
    const payload: { price: number; enabled: boolean; name?: string } = {
      price,
      enabled: draft.enabled,
    }
    if (item.category === 'title') {
      payload.name = validateCustomTitleName(draft.name)
    }
    busy.value = true
    await props.request(`/admin/rewards/catalog/${encodeURIComponent(item.id)}`, 'PATCH', payload)
    await loadOverview()
    notice.value = `商品「${payload.name ?? item.name}」已更新。`
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '更新商品失败'
  } finally {
    busy.value = false
  }
}

async function createCustomTitle() {
  if (busy.value) return
  error.value = ''
  notice.value = ''
  try {
    const name = validateCustomTitleName(newTitleName.value)
    const price = validateBoundedInteger(newTitlePrice.value, REWARD_LIMITS.itemPriceMin, REWARD_LIMITS.itemPriceMax, '新称号价格')
    busy.value = true
    await props.request('/admin/rewards/titles', 'POST', { name, price })
    newTitleName.value = ''
    newTitlePrice.value = 60
    await loadOverview()
    notice.value = `自定义称号「${name}」已创建。`
    emit('changed')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '创建自定义称号失败'
  } finally {
    busy.value = false
  }
}

async function openChildLedger(childId: number, reset = true) {
  selectedChildId.value = childId
  const reqId = ++childLedgerReqId
  childLedgerLoading.value = true
  childLedgerError.value = ''
  const cursor = reset ? null : childLedgerCursor.value
  const query = new URLSearchParams({ limit: '20' })
  if (cursor !== null && cursor !== '') query.set('cursor', String(cursor))
  try {
    const page = await props.request<LedgerPage>(`/admin/rewards/users/${childId}/ledger?${query}`)
    if (reqId !== childLedgerReqId) return
    childLedger.value = reset ? (page.items ?? []) : [...childLedger.value, ...(page.items ?? [])]
    childLedgerCursor.value = page.next_cursor ?? null
  } catch (cause) {
    if (reqId === childLedgerReqId) {
      childLedgerError.value = cause instanceof Error ? cause.message : '加载孩子流水失败'
    }
  } finally {
    if (reqId === childLedgerReqId) childLedgerLoading.value = false
  }
}

onMounted(() => {
  void loadOverview()
})

onBeforeUnmount(() => {
  childLedgerReqId++
})
</script>

<template>
  <section class="panel admin-rewards-panel" aria-labelledby="admin-rewards-heading">
    <div class="admin-rewards-head">
      <div>
        <p class="eyebrow">家长激励管理</p>
        <h2 id="admin-rewards-heading">钻石奖励与装扮设置</h2>
      </div>
      <button type="button" class="secondary" :disabled="loading || busy" @click="loadOverview">刷新</button>
    </div>

    <p class="fine">
      家庭统一规则。首装默认关闭，启用后新建的学习任务按规则结算；已兑换的装扮永久保留。
      不提供手工增减、赠送、转账或撤回钻石。
    </p>

    <div v-if="error" class="message error" role="alert">
      {{ error }}
      <button type="button" aria-label="关闭提示" @click="error = ''">×</button>
    </div>
    <div v-if="notice" class="message success" role="status">{{ notice }}</div>
    <p v-if="loading && !config" role="status">正在加载奖励设置…</p>

    <template v-if="config">
      <!-- 1. Global Enable / Disable Toggle -->
      <fieldset class="admin-rewards-section" :disabled="busy">
        <legend>总开关</legend>
        <div class="admin-toggle-row">
          <div>
            <strong>当前状态：</strong>
            <span :class="['badge', { inactive: !config.enabled }]">
              {{ config.enabled ? '已开启' : '已关闭' }}
            </span>
            <p class="fine">
              {{ config.enabled ? '开启后新建的学习任务可结算钻石，装扮屋可正常兑换。' : '已暂停发奖与新兑换；余额、流水与已拥有装扮保持可用。' }}
            </p>
          </div>
          <button
            type="button"
            :class="config.enabled ? 'secondary danger' : 'primary'"
            :disabled="busy"
            @click="requestToggleEnabled"
          >
            {{ config.enabled ? '关闭奖励功能' : '开启奖励功能' }}
          </button>
        </div>

        <div v-if="confirmDisable" class="database-warning admin-disable-confirm" role="alertdialog" aria-labelledby="disable-rewards-title">
          <strong id="disable-rewards-title">确认关闭钻石奖励功能？</strong>
          <p>{{ DISABLE_REWARDS_WARNING }}。关闭后立即暂停新发奖与新兑换，已赚余额、流水和已拥有装扮仍保留；再次开启后旧任务也不会补奖。</p>
          <div class="content-tools">
            <button type="button" class="danger restore-button" :disabled="busy" @click="applyEnabledState(false)">
              确认关闭
            </button>
            <button type="button" class="secondary" :disabled="busy" @click="confirmDisable = false">
              取消
            </button>
          </div>
        </div>
      </fieldset>

      <!-- 2. Rule Numbers -->
      <form class="admin-rewards-section" @submit.prevent="saveConfig">
        <fieldset :disabled="busy">
          <legend>奖励数值规则（有界非负整数）</legend>
          <div class="admin-rules-grid">
            <label>
              第 1 轮每题独立答对（0–100 钻）
              <input v-model.number="round1" type="number" inputmode="numeric" min="0" max="100" step="1" required />
            </label>
            <label>
              第 2 轮每题独立答对（0–100 钻）
              <input v-model.number="round2" type="number" inputmode="numeric" min="0" max="100" step="1" required />
            </label>
            <label>
              第 3 轮及以后每题（0–100 钻）
              <input v-model.number="round3" type="number" inputmode="numeric" min="0" max="100" step="1" required />
            </label>
            <label>
              5 连击加成（0–100 钻）
              <input v-model.number="combo5" type="number" inputmode="numeric" min="0" max="100" step="1" required />
            </label>
            <label>
              10 连击加成（0–100 钻）
              <input v-model.number="combo10" type="number" inputmode="numeric" min="0" max="100" step="1" required />
            </label>
            <label>
              15 连击加成（0–100 钻）
              <input v-model.number="combo15" type="number" inputmode="numeric" min="0" max="100" step="1" required />
            </label>
            <label>
              每账号每日上限（0–10,000 钻）
              <input v-model.number="dailyCap" type="number" inputmode="numeric" min="0" max="10000" step="1" required />
            </label>
          </div>
          <p class="fine">按服务器本地时区自然日计算每日上限；结算时读取当前配置，不做规则快照。</p>
          <div class="content-tools">
            <button type="submit" class="primary" :disabled="busy">保存奖励规则</button>
          </div>
        </fieldset>
      </form>

      <!-- 3. Custom Title Creation -->
      <form class="admin-rewards-section" @submit.prevent="createCustomTitle">
        <fieldset :disabled="busy">
          <legend>创建自定义称号</legend>
          <p class="fine">纯文本 1–24 字（自动去除首尾空白），不渲染 HTML；定价范围 0–100,000 钻。</p>
          <div class="admin-create-title-grid">
            <label>
              称号名称
              <input
                v-model="newTitleName"
                type="text"
                maxlength="24"
                required
                placeholder="例如：记忆小达人"
                autocomplete="off"
              />
            </label>
            <label>
              价格（钻）
              <input
                v-model.number="newTitlePrice"
                type="number"
                inputmode="numeric"
                min="0"
                max="100000"
                step="1"
                required
              />
            </label>
            <button type="submit" class="secondary" :disabled="busy || !newTitleName.trim()">添加称号</button>
          </div>
        </fieldset>
      </form>

      <!-- 4. Catalog Management -->
      <fieldset class="admin-rewards-section" :disabled="busy">
        <legend>商品目录管理</legend>
        <p class="fine">可调整任意商品价格（0–100,000 钻）和上架/下架状态；自定义称号支持改名。下架仅停止新兑换，已拥有者仍可穿戴；改价不补差价。</p>
        <div class="table-scroll" role="region" aria-label="装扮商品列表" tabindex="0">
          <table>
            <thead>
              <tr>
                <th scope="col">分类</th>
                <th scope="col">名称</th>
                <th scope="col">价格（钻）</th>
                <th scope="col">状态</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in catalog" :key="item.id">
                <td>{{ categoryLabel(item.category) }}</td>
                <td>
                  <template v-if="item.category === 'title' && itemDrafts[item.id]">
                    <label class="sr-only" :for="`title-name-${item.id}`">编辑称号名称</label>
                    <input
                      :id="`title-name-${item.id}`"
                      v-model="itemDrafts[item.id]!.name"
                      type="text"
                      maxlength="24"
                      required
                    />
                  </template>
                  <template v-else>{{ item.name }}</template>
                </td>
                <td>
                  <template v-if="itemDrafts[item.id]">
                    <label class="sr-only" :for="`item-price-${item.id}`">{{ item.name }} 价格</label>
                    <input
                      :id="`item-price-${item.id}`"
                      v-model.number="itemDrafts[item.id]!.price"
                      type="number"
                      inputmode="numeric"
                      min="0"
                      max="100000"
                      step="1"
                      class="admin-price-input"
                      required
                    />
                  </template>
                </td>
                <td>
                  <label v-if="itemDrafts[item.id]" class="admin-enabled-check">
                    <input v-model="itemDrafts[item.id]!.enabled" type="checkbox" />
                    <span>{{ itemDrafts[item.id]!.enabled ? '已上架' : '已下架' }}</span>
                  </label>
                </td>
                <td>
                  <button type="button" class="secondary" :disabled="busy" @click="saveCatalogItem(item)">保存</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </fieldset>

      <!-- 5. Children's Balances & Ledgers (Strictly Read-Only) -->
      <section class="admin-rewards-section" aria-labelledby="admin-children-balances">
        <h3 id="admin-children-balances">孩子钻石余额与流水（只读）</h3>
        <p class="fine">家长可查看所有孩子的余额及明细流水；系统不支持手工增减、赠送、转账或撤回。</p>
        <p v-if="!children.length" class="muted">暂无孩子账号。</p>
        <div v-else class="admin-children-grid">
          <article v-for="child in children" :key="child.id" class="admin-child-card">
            <div class="admin-child-meta">
              <strong>{{ child.username }}</strong>
              <span :class="['badge', { inactive: child.is_active === false || child.is_active === 0 }]">
                {{ child.is_active === false || child.is_active === 0 ? '已停用' : '正常' }}
              </span>
            </div>
            <p class="admin-child-balance">
              当前余额：<strong>{{ child.balance }} 钻</strong>
              <span class="fine">（今日已获 {{ child.earned_today ?? 0 }} 钻）</span>
            </p>
            <button
              type="button"
              class="secondary"
              :disabled="childLedgerLoading && selectedChildId === child.id"
              @click="openChildLedger(child.id, true)"
            >
              {{ selectedChildId === child.id ? '刷新流水' : '查看流水' }}
            </button>
          </article>
        </div>

        <div v-if="selectedChild" class="admin-child-ledger" aria-label="所选孩子钻石流水">
          <div class="shop-section-head">
            <h4>{{ selectedChild.username }} 的钻石流水（当前余额 {{ selectedChild.balance }} 钻）</h4>
            <button type="button" class="text-button" @click="selectedChildId = null">收起</button>
          </div>
          <p v-if="childLedgerError" class="message error" role="alert">{{ childLedgerError }}</p>
          <p v-if="childLedgerLoading && !childLedger.length" role="status">正在加载流水…</p>
          <p v-else-if="!childLedger.length" class="muted">该账号暂无钻石流水记录。</p>
          <div v-else class="table-scroll" role="region" :aria-label="`${selectedChild.username} 的钻石流水`" tabindex="0">
            <table>
              <thead>
                <tr>
                  <th scope="col">时间（本地）</th>
                  <th scope="col">说明</th>
                  <th scope="col">变动</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="entry in childLedger" :key="entry.id">
                  <td>{{ formatLocalTime(entry.created_at) }}</td>
                  <td>{{ formatLedgerReason(entry) }}</td>
                  <td :class="entry.delta >= 0 ? 'ledger-plus' : 'ledger-minus'">
                    {{ entry.delta >= 0 ? `+${entry.delta}` : entry.delta }} 钻
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="childLedgerCursor !== null" class="shop-ledger-more">
            <button
              type="button"
              class="secondary"
              :disabled="childLedgerLoading"
              @click="openChildLedger(selectedChild.id, false)"
            >
              {{ childLedgerLoading ? '正在加载…' : '加载更多' }}
            </button>
          </div>
        </div>
      </section>
    </template>
  </section>
</template>
