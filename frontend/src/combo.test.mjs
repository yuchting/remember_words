import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const moduleUrl = code => `data:text/javascript;base64,${Buffer.from(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText).toString('base64')}`

const comboAudioSource = await readFile(new URL('./comboAudio.ts', import.meta.url), 'utf8')
const comboAudioUrl = moduleUrl(comboAudioSource)
const comboAudio = await import(comboAudioUrl)

// 1. 纯逻辑分档、文案与时长硬上限检查
for (const [count, expectedTier] of [[-1, 0], [0, 0], [4, 0], [5, 1], [9, 1], [10, 2], [14, 2], [15, 3], [16, 3], [50, 3]]) {
  assert.equal(comboAudio.getComboTier(count), expectedTier, `combo=${count} 对应档位 ${expectedTier}`)
}
assert.equal(comboAudio.formatComboText(0), '')
assert.equal(comboAudio.formatComboText(-3), '')
assert.equal(comboAudio.formatComboText(1), '1 Combo！')
assert.equal(comboAudio.formatComboText(12), '12 Combo！')
assert.equal(comboAudio.formatComboText(16), '16 Combo！')

for (const valid of [5, 10, 15]) {
  assert.equal(comboAudio.parseComboMilestone(valid), valid)
}
for (const invalid of [null, undefined, 0, 1, 4, 6, 11, 14, 16, '5']) {
  assert.equal(comboAudio.parseComboMilestone(invalid), null)
}

// 提示音时长 <= 0.2s 且低音量
assert.ok(comboAudio.CHIME_PEAK_GAIN > 0 && comboAudio.CHIME_PEAK_GAIN <= 0.1, '提示音保持低音量')
for (const milestone of [5, 10, 15]) {
  const notes = comboAudio.CHIME_NOTES[milestone]
  assert.ok(notes.length > 0)
  for (const note of notes) {
    assert.ok(note.start + note.duration <= 0.2 + 1e-9, `里程碑 ${milestone} 音符结束时间超过 0.2s`)
  }
}

// 2. 音效控制器：默认关闭、本地持久化、朗读优先、新朗读打断、切题/离开清理
const createMemoryStorage = () => {
  const map = new Map()
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  }
}

const flushMicrotasks = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

{
  const storage = createMemoryStorage()
  const played = []
  let stoppedCount = 0
  const ctrl = comboAudio.createComboAudioController({
    storage,
    playChime: milestone => {
      played.push(milestone)
      return () => { stoppedCount++ }
    },
  })

  assert.equal(ctrl.isEnabled(), false, '音效默认关闭')
  const t0 = ctrl.beginFeedback()
  ctrl.queueMilestone(5, t0)
  await flushMicrotasks()
  assert.deepEqual(played, [], '关闭时不播放提示音')

  ctrl.setEnabled(true)
  assert.equal(storage.getItem(comboAudio.COMBO_SOUND_STORAGE_KEY), '1')
  await flushMicrotasks()
  assert.deepEqual(played, [], '开启开关不补播旧里程碑')

  // 朗读加载/播放期间全程优先，结束后反馈仍在时才播
  const t1 = ctrl.beginFeedback()
  ctrl.queueMilestone(5, t1)
  ctrl.onSpeechStart()
  await flushMicrotasks()
  assert.deepEqual(played, [], '朗读进行中不得播放提示音')

  // 音频失败立即回退到设备朗读（同 tick onSpeechEnd -> onSpeechStart）
  ctrl.onSpeechEnd()
  ctrl.onSpeechStart()
  await flushMicrotasks()
  assert.deepEqual(played, [], '失败回退新朗读期间不得插播提示音')

  ctrl.onSpeechEnd()
  await flushMicrotasks()
  assert.deepEqual(played, [5], '朗读结束后且反馈仍在显示时播放一次')

  // 新朗读开始（如点朗读例句）立刻停止正在播的提示音，且不重复播放
  ctrl.onSpeechStart()
  assert.equal(stoppedCount, 1, '新朗读开始立即停止提示音')
  ctrl.onSpeechEnd()
  await flushMicrotasks()
  assert.deepEqual(played, [5], '新朗读结束后不重播同一里程碑')

  // 换题/离开/退出在朗读结束前发生，必须清理待播
  const t2 = ctrl.beginFeedback()
  ctrl.queueMilestone(10, t2)
  ctrl.onSpeechStart()
  ctrl.cancel()
  ctrl.onSpeechEnd()
  await flushMicrotasks()
  assert.deepEqual(played, [5], '换题或离开后必须跳过待播提示音')

  // 关闭音效立即停止并清空待播
  const t3 = ctrl.beginFeedback()
  ctrl.queueMilestone(15, t3)
  await flushMicrotasks()
  assert.deepEqual(played, [5, 15])
  ctrl.setEnabled(false)
  assert.equal(stoppedCount, 2, '关闭开关立即停止当前提示音')
  assert.equal(storage.getItem(comboAudio.COMBO_SOUND_STORAGE_KEY), '0')

  // 新实例读取已保存偏好
  const storageOn = createMemoryStorage()
  storageOn.setItem(comboAudio.COMBO_SOUND_STORAGE_KEY, '1')
  const ctrl2 = comboAudio.createComboAudioController({ storage: storageOn, playChime: () => null })
  assert.equal(ctrl2.isEnabled(), true)
}

// 3. 提示独立于闪电持续 3.5 秒，新档位替换旧档位
{
  const sfc = await readFile(new URL('./ComboEffects.vue', import.meta.url), 'utf8')
  assert.match(sfc, /aria-live="polite"/)
  assert.match(sfc, /aria-hidden="true"/)
  assert.match(sfc, /combo-toast/)
  assert.match(sfc, /combo-fx-tier-/)

  const vue = await import(import.meta.resolve('vue'))
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const timers = new Map()
  let nextId = 0
  let now = 0
  globalThis.setTimeout = (fn, delay) => {
    const id = ++nextId
    timers.set(id, { fn, delay, at: now + delay })
    return id
  }
  globalThis.clearTimeout = id => { timers.delete(id) }
  const advance = ms => {
    now += ms
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= now) {
        timers.delete(id)
        entry.fn()
      }
    }
  }

  try {
    const props = vue.reactive({ milestone: null, triggerKey: 0 })
    let doneCount = 0
    globalThis.__comboProps = props
    globalThis.__comboDone = () => { doneCount++ }

    const script = sfc.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
      .replace('onUnmounted, ', '')
      .replace("from 'vue'", `from '${import.meta.resolve('vue')}'`)
      .replace("from './comboAudio'", `from '${comboAudioUrl}'`)
      .replace(/const props = defineProps<[\s\S]*?>\(\)/, 'const props = globalThis.__comboProps')
      .replace(/const emit = defineEmits<[\s\S]*?>\(\)/, 'const emit = (e) => { if (e === "done") globalThis.__comboDone() }')
      .replace(/defineExpose\([\s\S]*?\)/, '')

    const fx = await import(moduleUrl(`const onUnmounted = () => {};\n${script}\nexport { activeMilestone, runId, liveAnnouncement, clearEffect };`))

    assert.equal(fx.activeMilestone.value, null)
    assert.equal(fx.liveAnnouncement.value, '')

    props.milestone = 5
    props.triggerKey = 1
    await vue.nextTick()
    assert.equal(fx.activeMilestone.value, 5)
    assert.equal(fx.liveAnnouncement.value, '达成 5 连击！')
    assert.equal(timers.size, 1)
    advance(3499)
    assert.equal(fx.activeMilestone.value, 5)
    advance(1)
    assert.equal(fx.activeMilestone.value, null)
    assert.equal(fx.liveAnnouncement.value, '')
    assert.equal(doneCount, 1)

    // Tier 2 (10) -> 立即被 Tier 3 (15) 替换，单次仅播一档不叠加
    props.milestone = 10
    props.triggerKey = 2
    await vue.nextTick()
    assert.equal(fx.activeMilestone.value, 10)
    assert.equal(timers.size, 1)
    advance(1600)

    props.milestone = 15
    props.triggerKey = 3
    await vue.nextTick()
    assert.equal(fx.activeMilestone.value, 15)
    assert.equal(fx.liveAnnouncement.value, '达成 15 连击！')
    assert.equal(timers.size, 1, '新档位替换旧档位，绝不叠加计时器')
    advance(3000)
    assert.equal(fx.activeMilestone.value, 15)
    advance(500)
    assert.equal(fx.activeMilestone.value, null)
    assert.equal(doneCount, 2)

    // 断连后再次触发 5 仍可播放；主动清空立即取消
    props.milestone = 5
    props.triggerKey = 4
    await vue.nextTick()
    assert.equal(fx.runId.value, 4, '每个里程碑只触发一次')
    assert.equal(fx.activeMilestone.value, 5)
    props.milestone = null
    await vue.nextTick()
    assert.equal(fx.activeMilestone.value, null)
    assert.equal(timers.size, 0, '离开清空特效及定时器')
  } finally {
    delete globalThis.__comboProps
    delete globalThis.__comboDone
    globalThis.setTimeout = realSetTimeout
    globalThis.clearTimeout = realClearTimeout
  }
}

// 4. combo.css 与 main.ts 样式契约：非阻塞覆盖层、减少动态效果静态降级、窄屏适配、时长 <= 1.5s
{
  const css = await readFile(new URL('./combo.css', import.meta.url), 'utf8')
  const mainTs = await readFile(new URL('./main.ts', import.meta.url), 'utf8')
  assert.match(mainTs, /import '\.\/combo\.css'/)
  assert.match(css, /\.combo-fx-overlay\s*\{[^}]*position:\s*fixed[^}]*inset:\s*0[^}]*pointer-events:\s*none/s)
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/)
  assert.match(css, /\.combo-fx-stage\s*\{\s*display:\s*none/)
  assert.match(css, /\.combo-toast\s*\{[^}]*display:\s*inline-flex/s)
  assert.match(css, /animation: combo-strike 1\.5s/)
  assert.match(css, /\.study-progress\.combo-tier-1/)
  assert.match(css, /\.study-progress\.combo-tier-2/)
  assert.match(css, /\.study-progress\.combo-tier-3/)
  assert.match(css, /@media\s*\(max-width:\s*520px\)/)
  for (const match of css.matchAll(/animation:\s*[\w-]+\s+([\d.]+)s/g)) {
    assert.ok(Number(match[1]) <= 1.5, `CSS 动画时长 ${match[1]}s 超过 1.5s 上限`)
  }
}

// 5. App.vue 学习页连击接线：5/10/15 触发、12 Combo！、断连清空、刷新恢复不重播、重开报告不重播、ARIA 进度不变、轮次奖励明细、主题钩子
{
  const utils = moduleUrl(await readFile(new URL('./utils.ts', import.meta.url), 'utf8'))
  const app = await readFile(new URL('./App.vue', import.meta.url), 'utf8')

  // 模板结构检查：ARIA 进度条未被连击混入、无商城入口、轮次奖励明细、主题类绑定
  assert.match(app, /<progress[^>]*:value="item\.answered"\s+:max="item\.total \|\| 1"\s+aria-label="本轮进度"/)
  assert.match(app, /<strong class="combo-count">\{\{ comboText \}\}<\/strong><span class="combo-encourage">继续答题<\/span>/)
  assert.match(app, /class="panel study-panel" :class="studyThemeClass"/)
  assert.match(app, /独立答对奖励/)
  assert.match(app, /连击奖励/)
  assert.match(app, /实际到账/)
  assert.match(app, /已达到今日奖励上限/)
  const studySection = app.match(/<main v-else-if="session" class="study-layout">[\s\S]*?<\/main>/)[0]
  assert.doesNotMatch(studySection, /装扮屋/, '答题界面不得出现商城入口')

  const script = app.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
    .replace('nextTick, onMounted,', 'nextTick,')
    .replace(', onUnmounted }', ' }')
    .replace('import.meta.env.BASE_URL', "'/'")
    .replace("from 'vue'", `from '${import.meta.resolve('vue')}'`)
    .replace("from './utils'", `from '${utils}'`)
    .replace("from './comboAudio'", `from '${comboAudioUrl}'`)
    .replace(/^import .+ from '\.\/[^']+\.vue'\s*$/gm, '')

  let now = 0
  let tick
  const storage = createMemoryStorage()
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true })
  Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true })
  globalThis.setInterval = fn => { tick = fn; return 1 }
  globalThis.clearInterval = () => { tick = undefined }
  globalThis.window = { speechSynthesis: {} }
  globalThis.document = { body: {}, activeElement: null }
  globalThis.speechSynthesis = { cancel() {}, speak: value => { value.onend?.() } }
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }

  const state = await import(moduleUrl(`const onMounted = () => {}; const onUnmounted = () => {};\n${script}\nexport { session, item, answer, answered, content, report, currentCombo, comboTier, comboText, comboMilestone, comboMilestoneKey, comboSoundEnabled, toggleComboSound, activeStudyTheme, studyThemeClass, submit, continueStudy, loadNext, resumeStudy, showPreviousReport, leaveStudy, cooldownSeconds };`))

  // 默认音效关闭，切换后持久化
  assert.equal(state.comboSoundEnabled.value, false, '学习页音效默认关闭')
  state.toggleComboSound()
  assert.equal(state.comboSoundEnabled.value, true)
  assert.equal(storage.getItem(comboAudio.COMBO_SOUND_STORAGE_KEY), '1')
  state.toggleComboSound()
  assert.equal(state.comboSoundEnabled.value, false)

  // 主题钩子绑定
  assert.equal(state.studyThemeClass.value, '')
  state.activeStudyTheme.value = 'bow-tea-party'
  assert.equal(state.studyThemeClass.value, 'study-theme-bow-tea-party')
  state.activeStudyTheme.value = null

  // 刷新恢复 item.combo = 12 -> 显示「12 Combo！」、档位 2，且绝不重播特效
  let nextResponse = { complete: false, item: { id: 20, round_number: 1, answered: 12, total: 20, remaining: 8, meaning: '苹果', combo: 12 } }
  let answerResponse = { word: 'apple', meaning: '苹果', correct: true, combo: 13, combo_milestone: null }
  let reportResponse = {
    round_number: 1, correct: 12, wrong: 0, unanswered: 0, words: [],
    reward: { settled: true, correct_count: 12, best_combo: 10, unit_points: 3, base_points: 36, combo_bonus: 6, raw_points: 42, daily_cap: 120, earned_before: 100, earned: 20, capped: true, local_day: '2026-12-14', settled_at: 1700000000 },
  }

  globalThis.fetch = async url => {
    if (url.endsWith('/next')) return Response.json(nextResponse)
    if (url.endsWith('/answer')) return Response.json(answerResponse)
    if (url.includes('/rounds/')) return Response.json(reportResponse)
    if (url.endsWith('/decks')) return Response.json([])
    if (url.endsWith('/reviews/due')) return Response.json({ count: 0, decks: [] })
    if (url.endsWith('/study/active')) return Response.json({ sessions: [] })
    throw new Error(`Unexpected URL: ${url}`)
  }

  await state.resumeStudy({ id: 7, round_number: 1, total: 20, answered: 12, correct: 12, remaining: 8 })
  assert.equal(state.currentCombo.value, 12)
  assert.equal(state.comboTier.value, 2)
  assert.equal(state.comboText.value, '12 Combo！')
  assert.equal(state.comboMilestone.value, null, '刷新恢复不重播里程碑特效')
  assert.equal(state.comboMilestoneKey.value, 0)
  assert.equal(state.item.value.answered, 12, '进度条语义值由 answered 决定，不被连击篡改')

  // 5 / 10 / 15 里程碑依次触发，16 保持最高档但不触发特效
  for (const [combo, milestone, expectedTier, expectedKey] of [
    [5, 5, 1, 1],
    [10, 10, 2, 2],
    [15, 15, 3, 3],
    [16, null, 3, 3],
  ]) {
    state.answered.value = false
    state.content.value = null
    state.answer.value = 'apple'
    answerResponse = { word: 'apple', meaning: '苹果', correct: true, combo, combo_milestone: milestone }
    await state.submit()
    assert.equal(state.currentCombo.value, combo)
    assert.equal(state.comboTier.value, expectedTier)
    assert.equal(state.comboText.value, `${combo} Combo！`)
    assert.equal(state.comboMilestone.value, milestone ?? 15, '普通答题不截断上次提示')
    assert.equal(state.comboMilestoneKey.value, expectedKey)
  }

  state.comboMilestone.value = null // 提示到时触发 done
  // 断连：恢复默认档位 0、清空连击文字、无惩罚
  state.answered.value = false
  state.content.value = null
  state.answer.value = 'wrong'
  answerResponse = { word: 'apple', meaning: '苹果', correct: false, practice_pending: true, combo: 0, combo_milestone: null }
  await state.submit()
  assert.equal(state.currentCombo.value, 0)
  assert.equal(state.comboTier.value, 0)
  assert.equal(state.comboText.value, '')
  assert.equal(state.comboMilestone.value, null)

  // 即时巩固不触发里程碑（即使后端 mock 异常传入也防御拦截）
  state.item.value = { id: 20, round_number: 1, answered: 12, total: 20, remaining: 8, meaning: '苹果', practice_pending: true }
  state.answered.value = false
  state.content.value = null
  state.answer.value = 'apple'
  answerResponse = { word: 'apple', meaning: '苹果', correct: false, practice: true, spelling_correct: true, combo: 0, combo_milestone: 5 }
  await state.submit()
  assert.equal(state.comboMilestone.value, null, '即时巩固绝不触发里程碑特效')
  assert.equal(state.comboMilestoneKey.value, 3)

  // 末题达成里程碑
  state.item.value = { id: 21, round_number: 1, answered: 13, total: 20, remaining: 7, meaning: '梨' }
  state.answered.value = false
  state.content.value = null
  state.answer.value = 'pear'
  answerResponse = { word: 'pear', meaning: '梨', correct: true, combo: 5, combo_milestone: 5, round_finished: true, round_number: 1 }
  await state.submit()
  assert.equal(state.comboMilestone.value, 5)
  assert.equal(state.comboMilestoneKey.value, 4)

  // 继续进入轮次报告：保留提示、归零连击、展示奖励明细
  now += 3000; tick?.()
  await state.continueStudy()
  assert.equal(state.comboMilestone.value, 5, '进入报告不截断末题提示')
  assert.equal(state.currentCombo.value, 0, '轮次结束归零连击')
  assert.equal(state.report.value.reward.earned, 20)
  assert.equal(state.report.value.reward.capped, true)

  // 重新打开上一轮报告不重播特效
  await state.showPreviousReport({ id: 7, round_number: 2, total: 20, answered: 0, correct: 0, remaining: 20 })
  assert.equal(state.comboMilestone.value, null)
  assert.equal(state.comboMilestoneKey.value, 4, '重新打开报告不重播动画')

  // 离开学习清理状态
  await state.leaveStudy()
  assert.equal(state.session.value, null)
  assert.equal(state.currentCombo.value, 0)
  assert.equal(state.comboMilestone.value, null)
}

console.log('combo Phase 3 checks passed')
