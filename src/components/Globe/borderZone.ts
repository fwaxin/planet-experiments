import * as THREE from 'three'
import { BORDER_STEP } from '../../lib/borders'
import { HEX_FINEST, HEX_SPACING } from '../../lib/hexGrid'
import type { DotLod } from './dotShading'

// Style « dense » : la grille des continents se resserre autour des frontières. Partagé
// entre les points (DotField), qui préparent et animent la zone, et le tracé (Borders).

/** Distance (rad, 70 km) au-delà de laquelle un point n'est jamais concerné. */
export const ZONE_REACH = 0.011
/** Demi-diagonale d'un bloc de hexDots, avec une marge. */
export const BLOCK_REACH = 0.008
/** Écart minimal entre deux points à l'écran dans la zone (pixels CSS). */
const MIN_GAP = 2.9
/** Passage d'une finesse à la suivante (niveaux par seconde). */
const LEVEL_SPEED = 3.3

/** Niveau de la grille au bord des frontières : le plus fin qui reste lisible. */
export function zoneLevel(lod: DotLod, camera: THREE.Camera, pixelRatio: number): number {
  const gap = (HEX_SPACING * 2) / (lod.pixel * pixelRatio * Math.max(camera.position.length() - 1, 0.01))
  return THREE.MathUtils.clamp(Math.floor(Math.log2(gap / MIN_GAP)), 0, HEX_FINEST)
}

/** Avance vers un niveau : fondu bref, jamais deux finesses superposées à l'arrêt. */
export function approachLevel(current: number | null, target: number, dt: number): number {
  if (current === null) return target
  return current + THREE.MathUtils.clamp(target - current, -dt * LEVEL_SPEED, dt * LEVEL_SPEED)
}

/** Distance (rad) d'un point de la sphère au tracé le plus proche, ou Infinity au-delà de `reach`. */
export function borderDistance(lines: THREE.Vector3[][], reach: number): (p: THREE.Vector3) => number {
  const key = (x: number, y: number, z: number) =>
    (Math.floor((x + 1) / reach) * 1024 + Math.floor((y + 1) / reach)) * 1024 + Math.floor((z + 1) / reach)
  // Chaque point des tracés est rangé dans son cube et les cubes voisins.
  const cells = new Map<number, number[]>()
  for (const { x, y, z } of lines.flat()) {
    for (let k = 0; k < 27; k++) {
      const cell = key(x + ((k % 3) - 1) * reach, y + ((Math.floor(k / 3) % 3) - 1) * reach, z + (Math.floor(k / 9) - 1) * reach)
      const list = cells.get(cell)
      if (list) list.push(x, y, z)
      else cells.set(cell, [x, y, z])
    }
  }
  // Les tracés sont échantillonnés : à mi-chemin de deux points, on est tout de même dessus.
  const slack = (BORDER_STEP / 2) ** 2
  return (p) => {
    const list = cells.get(key(p.x, p.y, p.z))
    if (!list) return Infinity
    let nearest = reach * reach
    for (let i = 0; i < list.length; i += 3) {
      const d = (list[i] - p.x) ** 2 + (list[i + 1] - p.y) ** 2 + (list[i + 2] - p.z) ** 2
      if (d < nearest) nearest = d
    }
    return nearest < reach * reach ? Math.sqrt(Math.max(0, nearest - slack)) : Infinity
  }
}
