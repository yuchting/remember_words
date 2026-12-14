export type ComboMilestone = 5 | 10 | 15
export type ComboTier = 0 | 1 | 2 | 3

export const COMBO_SOUND_STORAGE_KEY = 'remember_words_combo_sound'
export const MAX_CHIME_DURATION_SEC = 0.2

export function getComboTier(combo: number): ComboTier {
  if (!Number.isFinite(combo) || combo < 5) return 0
  if (combo < 10) return 1
  if (combo < 15) return 2
  return 3
}

export function parseComboMilestone(value: unknown): ComboMilestone | null {
  return value === 5 || value === 10 || value === 15 ? value : null
}

export function formatComboText(combo: number): string {
  return Number.isFinite(combo) && combo > 0 ? `${Math.floor(combo)} Combo！` : ''
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (
      typeof globalThis !== 'undefined'
      && 'localStorage' in globalThis
      && globalThis.localStorage
      && typeof globalThis.localStorage.getItem === 'function'
      && typeof globalThis.localStorage.setItem === 'function'
    ) {
      return globalThis.localStorage
    }
  } catch {
    // Storage access can throw in restricted contexts.
  }
  return null
}

export function loadComboSoundEnabled(storage: StorageLike | null = getDefaultStorage()): boolean {
  if (!storage) return false
  try {
    return storage.getItem(COMBO_SOUND_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

export function saveComboSoundEnabled(enabled: boolean, storage: StorageLike | null = getDefaultStorage()): void {
  if (!storage) return
  try {
    storage.setItem(COMBO_SOUND_STORAGE_KEY, enabled ? '1' : '0')
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

export interface ChimeNote {
  freq: number
  start: number
  duration: number
}

// Short, gentle low-volume chimes; every tier stays strictly <= 0.2s.
export const CHIME_NOTES: Record<ComboMilestone, ChimeNote[]> = {
  5: [
    { freq: 587.33, start: 0, duration: 0.08 },
    { freq: 880.0, start: 0.06, duration: 0.09 },
  ],
  10: [
    { freq: 587.33, start: 0, duration: 0.07 },
    { freq: 783.99, start: 0.055, duration: 0.07 },
    { freq: 1046.5, start: 0.105, duration: 0.075 },
  ],
  15: [
    { freq: 659.25, start: 0, duration: 0.065 },
    { freq: 880.0, start: 0.05, duration: 0.065 },
    { freq: 1174.66, start: 0.1, duration: 0.09 },
  ],
}

export const CHIME_PEAK_GAIN = 0.06

interface AudioContextConstructor {
  new (): AudioContext
}

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof globalThis === 'undefined') return null
  const candidate = (globalThis as Record<string, unknown>).AudioContext
    ?? (globalThis as Record<string, unknown>).webkitAudioContext
  return typeof candidate === 'function' ? (candidate as AudioContextConstructor) : null
}

export type PlayChimeFn = (milestone: ComboMilestone) => (() => void) | null

export function createWebAudioChimePlayer(): PlayChimeFn {
  let ctx: AudioContext | null = null

  return (milestone: ComboMilestone) => {
    const Ctor = getAudioContextConstructor()
    if (!Ctor) return null
    try {
      if (!ctx || ctx.state === 'closed') ctx = new Ctor()
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {})
      }
      const now = ctx.currentTime
      const master = ctx.createGain()
      master.gain.setValueAtTime(CHIME_PEAK_GAIN, now)
      master.connect(ctx.destination)

      const oscillators: OscillatorNode[] = []
      const gains: GainNode[] = []
      const notes = CHIME_NOTES[milestone]
      let maxEnd = 0

      for (const note of notes) {
        const startOffset = Math.min(note.start, MAX_CHIME_DURATION_SEC)
        const endOffset = Math.min(note.start + note.duration, MAX_CHIME_DURATION_SEC)
        if (endOffset <= startOffset) continue
        maxEnd = Math.max(maxEnd, endOffset)

        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'triangle'
        osc.frequency.setValueAtTime(note.freq, now + startOffset)

        const attackEnd = Math.min(startOffset + 0.012, endOffset)
        gain.gain.setValueAtTime(0.0001, now + startOffset)
        gain.gain.linearRampToValueAtTime(1, now + attackEnd)
        gain.gain.exponentialRampToValueAtTime(0.0001, now + endOffset)

        osc.connect(gain)
        gain.connect(master)
        osc.start(now + startOffset)
        osc.stop(now + endOffset + 0.005)
        oscillators.push(osc)
        gains.push(gain)
      }

      let stopped = false
      const stop = () => {
        if (stopped) return
        stopped = true
        try {
          if (ctx && ctx.state !== 'closed') {
            master.gain.cancelScheduledValues(ctx.currentTime)
            master.gain.setValueAtTime(0.0001, ctx.currentTime)
          }
          for (const osc of oscillators) {
            try { osc.stop() } catch { /* already stopped */ }
            try { osc.disconnect() } catch { /* ignore */ }
          }
          for (const gain of gains) {
            try { gain.disconnect() } catch { /* ignore */ }
          }
          try { master.disconnect() } catch { /* ignore */ }
        } catch {
          // Ignore teardown errors.
        }
      }

      const lastOsc = oscillators[oscillators.length - 1]
      if (lastOsc) {
        lastOsc.onended = () => {
          stopped = true
          try { master.disconnect() } catch { /* ignore */ }
        }
      }
      if (maxEnd <= 0) {
        stop()
        return null
      }
      return stop
    } catch {
      return null
    }
  }
}

export interface ComboAudioControllerOptions {
  storage?: StorageLike | null
  playChime?: PlayChimeFn
  scheduleCheck?: (fn: () => void) => void
}

export interface ComboAudioController {
  isEnabled(): boolean
  setEnabled(enabled: boolean): void
  beginFeedback(): number
  queueMilestone(milestone: ComboMilestone, feedbackToken?: number): void
  onSpeechStart(): void
  onSpeechEnd(): void
  stopActive(): void
  cancel(): void
  hasPending(): boolean
}

export function createComboAudioController(options: ComboAudioControllerOptions = {}): ComboAudioController {
  const storage = options.storage !== undefined ? options.storage : getDefaultStorage()
  const playChime = options.playChime ?? createWebAudioChimePlayer()
  const scheduleCheck = options.scheduleCheck ?? ((fn: () => void) => { void Promise.resolve().then(fn) })

  let enabled = loadComboSoundEnabled(storage)
  let feedbackVisible = false
  let feedbackToken = 0
  let speechBusy = false
  let pendingMilestone: ComboMilestone | null = null
  let pendingToken: number | null = null
  let activeStop: (() => void) | null = null
  let checkScheduled = false

  function stopActive() {
    const stop = activeStop
    activeStop = null
    if (stop) {
      try { stop() } catch { /* ignore */ }
    }
  }

  function flushIfReady() {
    checkScheduled = false
    if (!enabled || !feedbackVisible || speechBusy) return
    if (pendingMilestone === null || pendingToken !== feedbackToken) {
      pendingMilestone = null
      pendingToken = null
      return
    }
    const milestone = pendingMilestone
    pendingMilestone = null
    pendingToken = null
    stopActive()
    activeStop = playChime(milestone)
  }

  function requestCheck() {
    if (checkScheduled || pendingMilestone === null) return
    checkScheduled = true
    scheduleCheck(flushIfReady)
  }

  return {
    isEnabled() {
      return enabled
    },
    setEnabled(next: boolean) {
      enabled = !!next
      saveComboSoundEnabled(enabled, storage)
      if (!enabled) {
        pendingMilestone = null
        pendingToken = null
        stopActive()
      }
    },
    beginFeedback() {
      stopActive()
      pendingMilestone = null
      pendingToken = null
      feedbackVisible = true
      feedbackToken++
      return feedbackToken
    },
    queueMilestone(milestone: ComboMilestone, token = feedbackToken) {
      if (!enabled || !feedbackVisible || token !== feedbackToken) return
      pendingMilestone = milestone
      pendingToken = token
      requestCheck()
    },
    onSpeechStart() {
      speechBusy = true
      // Word/example speech always takes priority: stop any playing chime immediately.
      stopActive()
    },
    onSpeechEnd() {
      speechBusy = false
      if (enabled && feedbackVisible && pendingMilestone !== null && pendingToken === feedbackToken) {
        requestCheck()
      }
    },
    stopActive,
    cancel() {
      feedbackVisible = false
      feedbackToken++
      pendingMilestone = null
      pendingToken = null
      stopActive()
    },
    hasPending() {
      return pendingMilestone !== null
    },
  }
}
