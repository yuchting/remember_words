export function deckStatistics(words: { stage: number; due_at: number | null }[], now = Date.now() / 1000) {
  const stages = Array.from({ length: 7 }, (_, index) => ({ stage: index - 1, count: 0 }))
  for (const word of words) stages[word.stage + 1]!.count++
  const total = words.length
  const unlearned = stages[0]!.count
  const passed = total - unlearned
  return { total, passed, unlearned, percentage: total ? Math.round(passed / total * 1000) / 10 : 0,
    due: words.filter(word => word.due_at !== null && word.due_at <= now).length, stages }
}

export function errorMessage(detail: unknown): string {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) return detail.map(errorMessage).join('；')
  if (detail && typeof detail === 'object') {
    const value = detail as Record<string, unknown>
    if (typeof value.msg === 'string') return value.msg
    if ('detail' in value) return errorMessage(value.detail)
    return JSON.stringify(detail)
  }
  return '请求失败，请稍后重试'
}

export function reviewComplete(groups: { indices: number[] }[], included: boolean[], choices: Record<number, string>): boolean {
  return groups.every((group, i) => {
    const choice = choices[i]
    const selected = group.indices.filter(index => included[index])
    return choice === 'none' ? selected.length === 0
      : choice !== undefined && selected.length === 1 && String(selected[0]) === choice
  })
}

export function parseImport(text: string): Record<string, unknown>[] {
  const value: unknown = JSON.parse(text)
  if (!Array.isArray(value) || !value.length) throw new Error('JSON 必须是非空单词数组')
  if (!value.every(item => item && typeof item === 'object' && !Array.isArray(item)
    && typeof item.word === 'string' && item.word.trim()
    && typeof item.meaning === 'string' && item.meaning.trim())) {
    throw new Error('每项必须包含非空字符串 word（英文）和 meaning（中文）')
  }
  return value as Record<string, unknown>[]
}

type DiffPart = { text: string; kind: 'same' | 'wrong' | 'missing' }

export function answerDiff(answer: string, expected: string): DiffPart[] {
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null
  // ponytail: English casing only for alignment; scoring still uses server-side Unicode casefold.
  const tokens = (text: string) => text.split(/(\s*,\s*)/).flatMap((part, i) => i % 2
    ? [{ text: part, key: ',' }]
    : (segmenter ? Array.from(segmenter.segment(part), ({ segment }) => segment) : Array.from(part))
      .map(text => ({ text, key: text.normalize('NFC').toLowerCase() })))
  const a = tokens(answer.trim()), b = tokens(expected.trim())
  if (/^\S+$/.test(answer.trim()) && /\S\s+\S/.test(expected)
    && a.map(token => token.key).join('') !== b.map(token => token.key).join('').replace(/\s/g, '')) {
    // ponytail: align one submitted word to one expected word; multi-word input uses character alignment.
    const phrase = expected.trim()
    const candidates = Array.from(phrase.matchAll(/\S+/g), match => {
      const parts = answerDiff(answer, match[0])
      const cost = parts.reduce((sum, part) => sum + (part.kind === 'same' ? 0 : Array.from(part.text).length), 0)
      return { start: match.index, end: match.index + match[0].length, parts, cost }
    })
    const best = candidates.reduce((a, b) => b.cost < a.cost ? b : a)
    return [
      ...(best.start ? [{ text: phrase.slice(0, best.start), kind: 'missing' as const }] : []),
      ...best.parts,
      ...(best.end < phrase.length ? [{ text: phrase.slice(best.end), kind: 'missing' as const }] : []),
    ]
  }
  const suffix: string[] = []
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix].key === b[prefix].key) prefix++
  // Keep a shared ending together, e.g. “in of” vs “in front of”.
  while (a.length > prefix && b.length > prefix && a.at(-1)!.key === b.at(-1)!.key) {
    suffix.push(a.pop()!.text)
    b.pop()
  }
  const distance = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length; i >= 0; i--) {
    for (let j = b.length; j >= 0; j--) {
      distance[i][j] = i === a.length ? b.length - j : j === b.length ? a.length - i
        : a[i].key === b[j].key ? distance[i + 1][j + 1]
        : 1 + Math.min(distance[i + 1][j + 1], distance[i + 1][j], distance[i][j + 1])
    }
  }
  const parts: DiffPart[] = []
  function add(text: string, kind: typeof parts[number]['kind']) {
    if (!text) return
    const last = parts.at(-1)
    if (last?.kind === kind) last.text += text
    else parts.push({ text, kind })
  }
  add(answer.slice(0, answer.length - answer.trimStart().length), 'same')
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i].key === b[j].key) {
      add(a[i++].text, 'same'); j++
    } else if (i < a.length && j < b.length && distance[i][j] === 1 + distance[i + 1][j + 1]) {
      add(a[i++].text, 'wrong'); j++
    } else if (i < a.length && distance[i][j] === 1 + distance[i + 1][j]) {
      add(a[i++].text, 'wrong')
    } else {
      add(b[j++].text, 'missing')
    }
  }
  add(suffix.reverse().join('') + (answer.trim() ? answer.slice(answer.trimEnd().length) : ''), 'same')
  return parts
}
