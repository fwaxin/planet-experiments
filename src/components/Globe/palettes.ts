import { createContext, useContext } from 'react'

/** Teinte de la planète et couleurs qui doivent s'accorder avec elle. */
export interface Palette {
  id: string
  label: string
  /** Points des continents côté éclairé, teinte des terres, liseré. */
  accent: string
  /** Teinte des points vers le bord du globe et côté ombre (dégradé). */
  shade: string
  /** Lumière bleutée de l'atmosphère sur les nuages (couleur déjà à sa luminosité finale). */
  atmosphere: string
  /** Teinte de l'eau (hauts-fonds) ; l'océan et le reflet du ciel en prennent une pointe. */
  water: string
  /** Teinte du soleil sur les nuages. */
  glowWarm: string
  /** Liseré de l'atmosphère à la limite du jour et de la nuit. */
  dusk: string
  /** Voie lactée : centre et bords (teintes très sombres). */
  galaxyWarm: string
  galaxyCold: string
  arcFrom: string
  arcTo: string
  /** Marqueur de départ. */
  start: string
  /** Marqueurs des étapes suivantes. */
  stop: string
}

/**
 * Teinte retenue : ambre doré qui vire au rose vers le bord et dans l'ombre,
 * atmosphère bleue (contraste chaud/froid), arcs magenta → blanc.
 */
export const AMBER: Palette = {
  id: 'amber',
  label: 'Ambre',
  accent: '#ffc97a',
  shade: '#ff5f8a',
  atmosphere: '#24467f',
  water: '#1a6470',
  glowWarm: '#ffb27a',
  dusk: '#ff7a45',
  galaxyWarm: '#4a3d46',
  galaxyCold: '#262d55',
  arcFrom: '#ff5fd2',
  arcTo: '#ffffff',
  start: '#7fe7ff',
  stop: '#ff5fd2',
}

export const PaletteContext = createContext<Palette>(AMBER)
export const usePalette = () => useContext(PaletteContext)
