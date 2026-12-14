// 先构建 frontend，再用可解析 playwright 的 Node 环境执行 node frontend/ui.test.cjs。
const { chromium } = require('playwright')
const assert = require('node:assert/strict')
const path = require('node:path')

const long = 'EnglishVocabulary'.repeat(5)
const decks = ['校园生活', '动物世界', long].map((name, i) => ({ id: i+1, name, total: 100, learned: 40, passed: 40, due: 6 }))
const word = { id: 1, word: long, meaning: '长释义'.repeat(24), stage: 0, example: long, correct: 0, attempts: 0, due_at: null, last_answer_at: null }
const responses = {
  '/auth/login': { id: 1, role: 'parent', username: '小明' },
  '/admin/users': [{ id: 2, username: long, role: 'child' }],
  '/decks': decks, '/decks/1': { ...decks[0], words: [word] }, '/decks/1/study': { id: 1 },
  '/reviews/due': { count: 18, decks: decks.map(d => ({ deck_id: d.id, count: d.due })) },
  '/study/active': { sessions: [] }, '/study/1/next': { item: { ...word, answered: 1, total: 100, remaining: 99 } },
  '/study/1/items/1/answer': { ...word, correct: false }, '/speech/settings': { enabled: false },
  '/admin/speech': { primary: 'off', fallback: 'off', azure: {}, google: {} },
  '/admin/speech/cache': { files: 0, bytes: 0, max_bytes: 1000000000 },
  '/statistics': { totals: { stages: { 0: 120 }, total: 300, passed: 120, due: 18 }, decks, first_round: { new: {}, review: {} }, mistakes: [], daily: [], upcoming_due: [] },
}

async function run(browser) {
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.host !== 'words.test') return route.abort()
    if (!url.pathname.startsWith('/api/')) return route.fulfill({ path: path.join(__dirname, 'dist', url.pathname === '/' ? 'index.html' : url.pathname) })
    const key = url.pathname.slice(4)
    if (key === '/auth/me') return route.fulfill({ status: 401, json: {} })
    if (!responses[key]) errors.push(key)
    return route.fulfill({ json: responses[key] ?? {} })
  })
  const click = name => page.getByRole('button', { name, exact: true }).first().click({ timeout: 4000 })
  async function check(name) {
    for (const [width, height] of [[1440,900],[1024,768],[812,375],[768,1024],[375,812],[320,640]]) {
      await page.setViewportSize({ width, height })
      const issues = await page.evaluate(() => {
        const issues = []
        if (document.documentElement.scrollWidth > innerWidth) issues.push('页面溢出')
        if (document.body.innerText.includes('Invalid Date')) issues.push('无效日期')
        if (innerWidth <= 960 && [...document.querySelectorAll('.word-list')].some(el => el.scrollWidth > el.clientWidth)) issues.push('词条卡片溢出')
        const buttons = [...document.querySelectorAll('button')].filter(b => b.offsetWidth)
        for (const b of buttons) {
          const r = b.getBoundingClientRect()
          if (b.scrollWidth > b.clientWidth + 1 || r.height < 44) issues.push(b.innerText)
          for (const other of buttons.slice(buttons.indexOf(b)+1)) {
            const s = other.getBoundingClientRect()
            if (r.left < s.right && r.right > s.left && r.top < s.bottom && r.bottom > s.top) issues.push(`${b.innerText} / ${other.innerText}`)
          }
        }
        return issues
      })
      assert.deepEqual(issues, [], `${name} ${width}: ${issues}`)
      if (process.env.UI_SHOTS && [1440,375].includes(width)) await page.screenshot({ path: path.join(process.env.UI_SHOTS, `${name}-${width}.png`), fullPage: true })
    }
  }
  await page.goto('http://words.test/')
  await page.route('**/api/auth/login', route => route.fulfill({ status: 401, json: { detail: '用户名或密码错误' } }), { times: 1 })
  await page.getByLabel('用户名').fill('小明')
  await page.getByLabel('密码').fill('fixture')
  await check('login')
  await click('登录')
  await page.getByRole('alert').waitFor({ timeout: 4000 })
  await check('login-error')
  await click('关闭错误提示')
  await page.getByLabel('密码').fill('fixture')
  await click('登录')
  await page.locator('.deck-card').first().waitFor()
  await check('decks')
  await click('选择复习词库')
  assert.ok(await page.locator('details[open]').isVisible())
  await click('全选词库')
  await click('取消全选')
  assert.equal(await page.locator('.review-banner button').innerText(), '选择复习词库')
  await click('全选词库')
  await check('review')
  for (const [name, selector] of [['总体统计','.statistics-bar'],['导入词库','.import-panel'],['个人备份','#personal-heading'],['家庭管理','.child-row'],['云端朗读','.speech-provider'],['我的词库','.deck-card'],['统计信息','.result-stats'],['← 返回词库','.deck-card'],['管理词库','.word-tools'],['编辑','.example-editor'],['← 返回词库','.deck-card'],['开始学习 →','#answer'],['展开软键盘','.keyboard']]) {
    await click(name)
    await page.locator(selector).first().waitFor({ timeout: 4000 })
    await check(name)
  }
  await page.locator('#answer').fill('wrong')
  await click('提交答案')
  await page.locator('.answer-card').waitFor({ timeout: 4000 })
  await check('wrong')
  assert.deepEqual(errors, [])
  console.log('Chromium 布局与交互检查通过')
}
chromium.launch().then(async browser => {
  try { await run(browser) } finally { await browser.close() }
})
