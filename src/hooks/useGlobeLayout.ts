import { useMemo, useSyncExternalStore } from 'react'

export interface ScreenOffset {
  /** Décalage (px) par rapport au centre de l'écran (+x → droite, +y → bas). */
  x: number
  y: number
}

export interface GlobeLayout {
  /** Position du centre du globe au repos (sans circuit) : en bas à droite, rogné. */
  idle: ScreenOffset
  /** Centre de la zone libre (hors panneau), où l'on cadre le circuit. */
  focus: ScreenOffset
  /** Rayon (px) dans lequel le circuit doit tenir une fois cadré. */
  fitRadius: number
  /** Distance de caméra de base (plus petite = globe plus gros). */
  distance: number
  /** Zone utile de l'écran (px), hors panneau : le circuit doit y tenir. */
  bounds: { left: number; top: number; right: number; bottom: number }
}

const PANEL_SPACE = 380 // largeur du panneau + marges (bureau)

/** Sérialisé en chaîne pour que useSyncExternalStore compare par valeur. */
const encode = (px: number[], distance: number) => [...px.map(Math.round), distance].join(',')

function compute(): string {
  const w = window.innerWidth
  const h = window.innerHeight
  if (w >= 860) {
    const freeW = w - PANEL_SPACE
    return encode([w * 0.2, h * 0.3, PANEL_SPACE / 2, 0, Math.min(freeW, h) * 0.47, PANEL_SPACE, 0, w, h], 2.3)
  }
  // Mobile : panneau en bas (≈ 46 % de la hauteur) → zone libre en haut.
  const freeH = h * 0.54
  return encode([w * 0.18, -h * 0.2, 0, -h * 0.23, Math.min(w, freeH) * 0.4, 0, 0, w, freeH], 3.4)
}

function subscribe(cb: () => void) {
  window.addEventListener('resize', cb)
  return () => window.removeEventListener('resize', cb)
}

/** Placement du globe à l'écran selon la mise en page. */
export function useGlobeLayout(): GlobeLayout {
  const key = useSyncExternalStore(subscribe, compute)
  return useMemo(() => {
    const [ix, iy, fx, fy, fitRadius, left, top, right, bottom, distance] = key.split(',').map(Number)
    return {
      idle: { x: ix, y: iy },
      focus: { x: fx, y: fy },
      fitRadius,
      distance,
      bounds: { left, top, right, bottom },
    }
  }, [key])
}
