// Run with Vite on LAYOUT_URL; Playwright installed separately, not an app dependency.
// PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs node frontend/src/layout.test.mjs
import assert from 'node:assert/strict'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  let authenticated = true
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    let value = []
    if (path.endsWith('/auth/me')) {
      if (!authenticated) return route.fulfill({ status: 401, json: { detail: '请先登录' } })
      value = { id: 1, role: 'parent', username: 'parent-layout-check', csrf_token: 'test' }
    }
    if (path.endsWith('/decks')) value = [{ id: 1, name: '小学英语单词与例句练习', total: 100, learned: 20, due: 10 }]
    if (path.endsWith('/reviews/due')) value = { count: 10, decks: [{ deck_id: 1, count: 10 }] }
    if (path.endsWith('/study/active')) value = { session: null, sessions: [] }
    if (path.endsWith('/admin/speech')) value = { primary: 'azure', fallback: 'google', browser_fallback: false, azure: { region: 'eastasia', voice: 'en-US-JennyNeural', key_set: true }, google: { voice: 'en-US-Neural2-F', key_set: false } }
    if (path.endsWith('/speech/cache')) value = { files: 1234, bytes: 5345280, max_bytes: 104857600 }
    if (path.endsWith('/speech/settings')) value = { enabled: false, browser_fallback: false }
    if (path.endsWith('/statistics')) value = { totals: { total: 100, passed: 20, due: 10, stages: { '-1': 80, '0': 20 } }, decks: [{ id: 1, name: '小学英语', total: 100, passed: 20, due: 10 }], mistakes: [], first_round: { new: { attempts: 0, correct: 0, accuracy: null }, review: { attempts: 0, correct: 0, accuracy: null } }, daily: [], upcoming_due: [], new_passed_available: false, new_passed_note: '历史未记录过关时间' }
    if (path.endsWith('/study') && route.request().method() === 'POST') value = { id: path.endsWith('/reviews/study') ? 2 : 1 }
    if (path.endsWith('/next')) value = { complete: false, additional_due_count: path.endsWith('/2/next') ? 12 : 0, item: { id: 1, round_number: 1, answered: 0, total: 100, remaining: 100, meaning: '非常美好的；精彩的；令人赞叹的' } }
    if (path.endsWith('/answer')) {
      const { answer, skip } = route.request().postDataJSON()
      const word = ['in of', 'infront of', 'frxnt'].includes(answer) ? 'in front of' : 'wonderful'
      value = { word, correct: false, spelling_correct: !skip && answer === word, meaning: '非常美好的', word_id: 1, example: 'We had a wonderful time learning English together.', example_translation: '我们一起学习英语，度过了美好的时光。' }
    }
    await route.fulfill({ json: value })
  })
  async function check(name, width, height) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}x${height} ${name}: no page overflow`)
    for (const button of await page.locator('main button:visible').all()) {
      if (await button.evaluate(el => !!el.closest('.table-scroll'))) continue
      const box = await button.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width + 1, `${name}: button within viewport`)
    }
    if (process.env.LAYOUT_SCREENSHOTS) await page.screenshot({ path: `${process.env.LAYOUT_SCREENSHOTS}/${width}x${height}-${name}.png`, fullPage: true })
  }
  for (const [width, height] of [[720, 480], [1280, 720], [480, 720], [800, 600]]) {
    await page.setViewportSize({ width, height })
    authenticated = false
    await page.goto(process.env.LAYOUT_URL || 'http://127.0.0.1:19387')
    await page.getByRole('button', { name: '登录', exact: true }).waitFor()
    await check('login', width, height)
    authenticated = true
    await page.reload()
    await page.getByRole('button', { name: '云端朗读', exact: true }).waitFor()
    await check('decks', width, height)
    await page.getByRole('button', { name: '选择复习词库', exact: true }).click()
    await page.getByRole('button', { name: '全选词库', exact: true }).click()
    await page.getByRole('button', { name: /复习所选词库/ }).click()
    await page.getByText(/所选词库另有 12 个词/).waitFor()
    await page.getByLabel('这次回忆吃力', { exact: false }).check()
    await page.getByRole('button', { name: '← 返回词库', exact: true }).click()
    for (const [label, name] of [['总体统计', 'statistics'], ['云端朗读', 'speech'], ['导入词库', 'import'], ['个人备份', 'backup'], ['家庭管理', 'family']]) {
      await page.getByRole('button', { name: label, exact: true }).first().click()
      await check(name, width, height)
    }
    await page.getByRole('button', { name: '我的词库', exact: true }).click()
    await page.getByRole('button', { name: '开始学习', exact: false }).last().click()
    await page.locator('#answer').waitFor()
    assert.equal(await page.getByRole('button', { name: '揭示答案', exact: true }).count(), 0)
    assert.equal(await page.locator('.answer-card').count(), 0)
    await check('study', width, height)
    if (width > height && height >= 600) {
      const submit = await page.getByRole('button', { name: '提交答案', exact: true }).boundingBox()
      assert.ok(submit.y + submit.height <= height, 'landscape submit button visible without scroll')
    }
    assert.equal(await page.locator('.keyboard').count(), 0, 'soft keyboard hidden by default')
    const toggle = page.getByRole('button', { name: '展开软键盘', exact: true })
    await toggle.click()
    await page.getByRole('button', { name: 'q', exact: true }).click()
    await page.getByRole('button', { name: '英文逗号', exact: true }).click()
    const answer = page.locator('#answer')
    assert.equal(await answer.inputValue(), 'q,')
    const clipboardAllowed = (el, type) => el.dispatchEvent(new ClipboardEvent(type, { bubbles: true, cancelable: true }))
    assert.equal(await answer.evaluate(clipboardAllowed, 'copy'), false)
    assert.equal(await answer.evaluate(clipboardAllowed, 'cut'), false)
    assert.equal(await answer.evaluate(clipboardAllowed, 'paste'), true)
    await check('keyboard', width, height)
    await answer.fill('wqnderfl')
    await page.getByRole('button', { name: '提交答案', exact: true }).click()
    await page.getByRole('button', { name: '朗读例句', exact: true }).waitFor()
    const speaker = page.getByRole('button', { name: '播放答案发音' })
    const heading = page.getByRole('heading', { name: 'wonderful', exact: true })
    assert.ok((await speaker.boundingBox()).x < (await heading.boundingBox()).x, 'speaker left of answer')
    await heading.dblclick()
    assert.equal(await page.evaluate(() => getSelection().toString()), '')
    await check('answer', width, height)
    await page.getByRole('button', { name: '编辑例句与译文', exact: true }).click()
    assert.equal(await page.getByLabel('完整英文例句').evaluate(clipboardAllowed, 'copy'), true)
    await page.getByRole('button', { name: '取消', exact: true }).click()
    const wrong = page.locator('.answer-wrong')
    await wrong.waitFor()
    assert.equal(await wrong.locator('s').textContent(), 'q')
    assert.equal(await wrong.locator('s').evaluate(el => getComputedStyle(el).textDecorationLine), 'line-through')
    assert.equal(await wrong.evaluate(el => getComputedStyle(el).color), 'rgb(180, 35, 24)')
    assert.equal(await page.locator('.answer-missing u').textContent(), 'u')
    assert.equal(await answer.count(), 0, 'diff replaces original input')
    await check('spelling-diff', width, height)
    if (width === 480) {
      await page.getByRole('button', { name: /^继续/ }).click()
      assert.equal(await answer.inputValue(), '')
      await answer.fill('in of')
      await page.getByRole('button', { name: '提交答案', exact: true }).click()
      const missing = page.locator('.answer-missing')
      await missing.waitFor()
      const omittedWord = missing.locator('u')
      assert.equal(await omittedWord.textContent(), 'front ')
      assert.equal(await omittedWord.evaluate(el => getComputedStyle(el).textDecorationLine), 'underline')
      assert.equal(await omittedWord.evaluate(el => getComputedStyle(el).color), 'rgb(180, 35, 24)')
      assert.ok(!(await missing.textContent()).includes('∧'))
      await page.getByRole('button', { name: /^继续/ }).click()
      await answer.fill('infront of')
      await page.getByRole('button', { name: '提交答案', exact: true }).click()
      await missing.waitFor()
      assert.equal(await missing.locator('u').textContent(), '∧')
      await page.getByRole('button', { name: /^继续/ }).click()
      await answer.fill('frxnt')
      await page.getByRole('button', { name: '提交答案', exact: true }).click()
      await wrong.waitFor()
      assert.equal(await wrong.locator('s').textContent(), 'x')
      assert.deepEqual(await missing.locator('u').allTextContents(), ['in ', ' of'])
      await page.getByRole('button', { name: /^继续/ }).click()
      await page.getByRole('button', { name: '不会，记一下', exact: true }).click()
      await page.getByText('还没记牢，继续后重输同一个词。').waitFor()
      assert.equal(await page.locator('.answer-diff').count(), 0)
    }
  }
  console.log('Chromium responsive layout checks passed: 720x480, 1280x720, 480x720, 800x600 (mock API)')
} finally {
  await browser.close()
}
