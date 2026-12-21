import { createContext, useContext } from 'react'

/** Teinte de la planète et couleurs qui doivent s'accorder avec elle. */
export interface Palette {
  id: string
  label: string
  /** Points des continents côté éclairé, teinte des terres, liseré. */
  accent: string
  /** Teinte des points vers le bord du globe et côté ombre (dégradé). */
  shade: string
  /** Halo atmosphérique 3D (couleur déjà à sa luminosité finale). */
  atmosphere: string
  /** Teinte de l'eau (hauts-fonds) ; l'océan et le reflet du ciel en prennent une pointe. */
  water: string
  /** Contour de la planète : côté soleil (chaud) et côté opposé (froid). */
  glowWarm: string
  glowCool: string
  /** Brouillard du fond : deux teintes très sombres. */
  fogA: string
  fogB: string
  arcFrom: string
  arcTo: string
  /** Marqueur de départ. */
  start: string
  /** Marqueurs des étapes suivantes. */
  stop: string
}

/**
 * Teinte retenue : ambre doré qui vire au rose vers le bord et dans l'ombre,
 * halo et contour bleus (contraste chaud/froid), arcs magenta → blanc.
 */
export const AMBER: Palette = {
  id: 'amber',
  label: 'Ambre',
  accent: '#ffc97a',
  shade: '#ff5f8a',
  atmosphere: '#24467f',
  water: '#0d2f30',
  glowWarm: '#ffb27a',
  glowCool: '#3d6bd6',
  fogA: '#1b1238',
  fogB: '#0a2433',
  arcFrom: '#ff5fd2',
  arcTo: '#ffffff',
  start: '#7fe7ff',
  stop: '#ff5fd2',
}

export const PaletteContext = createContext<Palette>(AMBER)
export const usePalette = () => useContext(PaletteContext)
