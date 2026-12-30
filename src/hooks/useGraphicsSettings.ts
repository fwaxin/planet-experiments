import { useEffect, useState } from 'react'
import { FRAME_RATES, type FrameRate } from '../lib/frameRate'

/** Niveau de détail : léger (machines modestes), équilibré (par défaut), réaliste. */
export type Quality = 'low' | 'medium' | 'high'

/** Dessin des frontières : perles sur le tracé, points de la grille, ou grille resserrée. */
export type BorderStyle = 'beads' | 'grid' | 'dense'

export interface GraphicsSettings {
  cloudsEnabled: boolean
  clouds: Quality
  ocean: Quality
  bordersEnabled: boolean
  borders: BorderStyle
  /** Images par seconde au maximum, ou choix automatique selon la machine. */
  frameRate: FrameRate | 'auto'
}

export const DEFAULT_SETTINGS: GraphicsSettings = {
  cloudsEnabled: true,
  clouds: 'medium',
  ocean: 'medium',
  bordersEnabled: false,
  borders: 'beads',
  frameRate: 'auto',
}

const STORAGE_KEY = 'planet3d:graphics'
const QUALITIES: Quality[] = ['low', 'medium', 'high']
const BORDER_STYLES: BorderStyle[] = ['beads', 'grid', 'dense']

function load(): GraphicsSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<GraphicsSettings> | null
    if (!raw) return DEFAULT_SETTINGS
    return {
      cloudsEnabled: typeof raw.cloudsEnabled === 'boolean' ? raw.cloudsEnabled : DEFAULT_SETTINGS.cloudsEnabled,
      clouds: QUALITIES.includes(raw.clouds as Quality) ? (raw.clouds as Quality) : DEFAULT_SETTINGS.clouds,
      ocean: QUALITIES.includes(raw.ocean as Quality) ? (raw.ocean as Quality) : DEFAULT_SETTINGS.ocean,
      bordersEnabled: typeof raw.bordersEnabled === 'boolean' ? raw.bordersEnabled : DEFAULT_SETTINGS.bordersEnabled,
      borders: BORDER_STYLES.includes(raw.borders as BorderStyle) ? (raw.borders as BorderStyle) : DEFAULT_SETTINGS.borders,
      frameRate: FRAME_RATES.includes(raw.frameRate as FrameRate) ? (raw.frameRate as FrameRate) : 'auto',
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

/** Réglages graphiques, mémorisés dans le navigateur (localStorage). */
export function useGraphicsSettings() {
  const [settings, setSettings] = useState<GraphicsSettings>(load)
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
    } catch {
      // Stockage indisponible (navigation privée…) : réglages non mémorisés.
    }
  }, [settings])
  const update = (patch: Partial<GraphicsSettings>) => setSettings((s) => ({ ...s, ...patch }))
  return [settings, update] as const
}

/** Niveau → valeur numérique pour les shaders (0, 1, 2). */
export const QUALITY_LEVEL: Record<Quality, number> = { low: 0, medium: 1, high: 2 }
