import assert from 'node:assert/strict'
import { answerDiff, deckStatistics, errorMessage, parseImport, reviewComplete } from './utils.ts'

assert.deepEqual(answerDiff(' aPqle ', 'apple'), [
  { text: ' aP', kind: 'same' }, { text: 'q', kind: 'wrong' }, { text: 'le ', kind: 'same' },
])
assert.deepEqual(answerDiff('aple', 'apple'), [
  { text: 'ap', kind: 'same' }, { text: 'p', kind: 'missing' }, { text: 'le', kind: 'same' },
])
assert.deepEqual(answerDiff('apxple', 'apple'), [
  { text: 'ap', kind: 'same' }, { text: 'x', kind: 'wrong' }, { text: 'ple', kind: 'same' },
])
assert.deepEqual(answerDiff('Cafe\u0301 ,  te!', 'café,tea'), [
  { text: 'Cafe\u0301 ,  te', kind: 'same' }, { text: '!', kind: 'wrong' },
])
assert.deepEqual(answerDiff('ice  cream', 'ice cream').filter(part => part.kind === 'wrong'), [{ text: ' ', kind: 'wrong' }])
assert.deepEqual(answerDiff('appl', 'apple').at(-1), { text: 'e', kind: 'missing' })
assert.deepEqual(answerDiff('in of', 'in front of'), [
  { text: 'in ', kind: 'same' }, { text: 'front ', kind: 'missing' }, { text: 'of', kind: 'same' },
])
assert.deepEqual(answerDiff('infront of', 'in front of').filter(part => part.kind !== 'same'), [{ text: ' ', kind: 'missing' }])
assert.deepEqual(answerDiff('in frxnt of', 'in front of').filter(part => part.kind !== 'same'), [{ text: 'x', kind: 'wrong' }])
assert.deepEqual(answerDiff('forward', 'look forward to'), [
  { text: 'look ', kind: 'missing' }, { text: 'forward', kind: 'same' }, { text: ' to', kind: 'missing' },
])
assert.deepEqual(answerDiff('forwrd', 'look forward to'), [
  { text: 'look ', kind: 'missing' }, { text: 'forw', kind: 'same' }, { text: 'a', kind: 'missing' },
  { text: 'rd', kind: 'same' }, { text: ' to', kind: 'missing' },
])
assert.deepEqual(answerDiff('look', 'look forward to').at(-1), { text: ' forward to', kind: 'missing' })
assert.deepEqual(answerDiff('lookforwardto', 'look forward to').filter(part => part.kind !== 'same'), [
  { text: ' ', kind: 'missing' }, { text: ' ', kind: 'missing' },
])

const empty = deckStatistics([], 100)
assert.equal(empty.percentage, 0)
assert.equal(empty.total, 0)
const stats = deckStatistics([{ stage: -1, due_at: null }, { stage: 0, due_at: 100 }, { stage: 5, due_at: 101 }], 100)
assert.deepEqual([stats.total, stats.passed, stats.unlearned, stats.due, stats.percentage], [3, 2, 1, 1, 66.7])
assert.deepEqual(stats.stages.map(stage => stage.count), [1, 1, 0, 0, 0, 0, 1])
assert.equal(deckStatistics([{ stage: 0, due_at: 101 }], 100).percentage, 100)

const groups = [{ indices: [0, 1] }, { indices: [2, 3] }]
assert.equal(reviewComplete(groups, [false, false, false, false], {}), false)
assert.equal(reviewComplete(groups, [true, false, false, true], { 0: '0', 1: '3' }), true)
assert.equal(reviewComplete(groups, [true, true, false, true], { 0: '0', 1: '3' }), false)
assert.equal(reviewComplete(groups, [false, false, false, true], { 0: 'none', 1: '3' }), true)
assert.equal(reviewComplete(groups, [false, true, false, true], { 0: 'none', 1: '3' }), false)

assert.equal(errorMessage({ detail: [{ msg: '密码过短' }] }), '密码过短')
assert.equal(errorMessage({ reason: 'bad' }), '{"reason":"bad"}')
assert.equal(parseImport('[{"word":"apple","meaning":"苹果"}]').length, 1)
for (const text of ['[]', '{}', '[null]', '[{"word":" ","meaning":"苹果"}]']) {
  assert.throws(() => parseImport(text))
}
console.log('导入校验与错误展示检查通过')
