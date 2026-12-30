/** Fréquences d'image proposées. */
export const FRAME_RATES = [30, 60, 120] as const
export type FrameRate = (typeof FRAME_RATES)[number]

/** null = inconnu : seuls les navigateurs basés sur Chromium donnent l'état de la batterie. */
export interface Power {
  charging: boolean | null
  /** Charge de 0 à 1. */
  level: number | null
}

/** Durée d'une fenêtre de mesure. */
const WINDOW_MS = 2000
/** Délai laissé au chargement (textures, compilation des shaders) avant de juger. */
const WARMUP_MS = 4000
/** Une cadence est tenue si l'image médiane atteint au moins cette part de l'objectif. */
const HELD = 0.85
const LOW_BATTERY = 0.2
const FIRST_RETRY_MS = 60_000
const MAX_RETRY_MS = 15 * 60_000

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]

/**
 * Choix automatique de la fréquence d'image. On part de 60 et on observe :
 * - cadence non tenue deux fenêtres de suite → cran inférieur (30 réguliers sont plus
 *   agréables que 45 irréguliers), puis nouvel essai de plus en plus espacé ;
 * - 120 seulement si l'écran le permet et que la machine est sur secteur ;
 * - 30 quand la batterie est presque vide.
 */
export class AutoFrameRate {
  rate: FrameRate = 60
  private power: Power = { charging: null, level: null }
  private ticks: number[] = []
  private frames: number[] = []
  private windowStart = 0
  private quietUntil = 0
  private misses = 0
  private retryAt = 0
  private retryDelay = FIRST_RETRY_MS

  constructor(now: number) {
    this.reset(now)
  }

  /** Repart de zéro : réglages, taille de fenêtre ou alimentation ont changé. */
  reset(now: number) {
    this.retryAt = 0
    this.retryDelay = FIRST_RETRY_MS
    this.rate = Math.min(60, this.ceiling()) as FrameRate
    this.pause(now, WARMUP_MS)
  }

  /** Ignore les mesures pendant `ms` (retour sur l'onglet, changement de cadence…). */
  pause(now: number, ms = 1000) {
    this.quietUntil = now + ms
    this.windowStart = this.quietUntil
    this.ticks = []
    this.frames = []
    this.misses = 0
  }

  setPower(power: Power, now: number) {
    const before = this.ceiling()
    this.power = power
    if (this.ceiling() !== before) this.reset(now)
  }

  /** `tick` : durée d'un rafraîchissement de l'écran ; `frame` : durée d'une image rendue, s'il y en a une. */
  sample(now: number, tick: number, frame: number | null) {
    if (now < this.quietUntil) return
    this.ticks.push(tick)
    if (frame !== null) this.frames.push(frame)
    if (now - this.windowStart < WINDOW_MS || this.frames.length < 10) return

    const fps = 1000 / median(this.frames)
    const screen = 1000 / median(this.ticks)
    this.windowStart = now
    this.ticks = []
    this.frames = []

    if (fps < this.rate * HELD) {
      if (++this.misses < 2 || this.rate === 30) return
      this.rate = this.rate === 120 ? 60 : 30
      this.retryAt = now + this.retryDelay
      this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_MS)
      this.pause(now)
      return
    }
    this.misses = 0
    if (this.rate >= this.ceiling() || now < this.retryAt) return
    const next = this.rate === 30 ? 60 : 120
    // Un écran plus lent que la cadence visée ne montrerait aucune différence.
    if (screen < next * HELD) return
    this.rate = next
    this.pause(now)
  }

  private ceiling(): FrameRate {
    const { charging, level } = this.power
    if (charging) return 120
    return level !== null && level <= LOW_BATTERY ? 30 : 60
  }
}
