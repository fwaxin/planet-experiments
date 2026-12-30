import * as THREE from 'three'
import type { BorderStyle } from '../../hooks/useGraphicsSettings'
import { groundSampler, RELIEF_LIFT, type Elevation } from '../../lib/elevation'
import { GLOBE_RADIUS, vector3ToLatLng } from '../../lib/geo'
import { BORDER_STEP, gridLines } from '../../lib/borders'
import { HEX_FINEST, HEX_LEVELS, HEX_SPACING, hexDots } from '../../lib/hexGrid'
import { BLOCK_REACH, borderDistance } from './borderZone'

/** Rayon des frontières au niveau de la mer : juste au-dessus des points. */
export const BORDER_LIFT = 1.0014

const between = new THREE.Vector3()

const corners = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0])

interface Instances {
  /** Longueur = altitude. */
  position: number[]
  /** Niveau de détail, avancée le long du tracé (0 à 1). */
  info: number[]
}

function toGeometry({ position, info }: Instances): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(corners, 3))
  geometry.setIndex([0, 1, 2, 0, 2, 3])
  geometry.setAttribute('aPosition', new THREE.InstancedBufferAttribute(new Float32Array(position), 3))
  geometry.setAttribute('aInfo', new THREE.InstancedBufferAttribute(new Float32Array(info), 2))
  geometry.instanceCount = info.length / 2
  return geometry
}

/** Prépare la géométrie d'un style, par étapes (la grille est longue à parcourir). */
export function* buildBorders(
  allLines: THREE.Vector3[][],
  elevation: Elevation,
  style: BorderStyle,
): Generator<void, THREE.InstancedBufferGeometry> {
  const out: Instances = { position: [], info: [] }
  const ground = groundSampler(elevation)
  yield
  const lifted = (p: THREE.Vector3): [number, number, number] => {
    const { lat, lng } = vector3ToLatLng(p)
    const r = GLOBE_RADIUS * (BORDER_LIFT + ground(lat, lng) * RELIEF_LIFT)
    return [p.x * r, p.y * r, p.z * r]
  }

  if (style === 'beads') {
    for (const points of allLines) {
      points.forEach((p, i) => {
        out.position.push(...lifted(p))
        // Une perle sur quatre toujours visible, les autres selon le zoom.
        out.info.push(i % 4 === 0 ? 0 : i % 2 === 0 ? 1 : 2, i / (points.length - 1))
      })
    }
    return toGeometry(out)
  }

  // Grille : chaque tracé devient une chaîne de points voisins, large d'un seul point,
  // sur la trame des continents. Une chaîne par finesse de trame ; le zoom choisit.
  // Le style dense ajoute la finesse réservée aux abords des frontières.
  const lines = gridLines(allLines)
  const finest = style === 'dense' ? HEX_FINEST : HEX_LEVELS - 1
  const cell = HEX_SPACING * 2
  const cellOf = (x: number, y: number, z: number) =>
    (Math.floor((x + 1) / cell) * 1024 + Math.floor((y + 1) / cell)) * 1024 + Math.floor((z + 1) / cell)
  /** Points de la trame proches d'un tracé, rangés par petits cubes. */
  const cells = new Map<number, { p: THREE.Vector3; level: number }[]>()
  for (const points of lines) {
    for (const p of points) {
      for (let k = 0; k < 27; k++) {
        const key = cellOf(p.x + ((k % 3) - 1) * cell, p.y + ((Math.floor(k / 3) % 3) - 1) * cell, p.z + (Math.floor(k / 9) - 1) * cell)
        if (!cells.has(key)) cells.set(key, [])
      }
    }
  }
  yield
  yield* hexDots(0, HEX_LEVELS - 1, (p, _lat, _lng, level) => {
    cells.get(cellOf(p.x, p.y, p.z))?.push({ p: p.clone(), level })
  })
  if (finest >= HEX_LEVELS) {
    const reach = HEX_SPACING * 0.3
    const distance = borderDistance(lines, BLOCK_REACH + reach)
    yield
    yield* hexDots(
      HEX_LEVELS,
      finest,
      (p, _lat, _lng, level) => {
        if (distance(p) < reach) cells.get(cellOf(p.x, p.y, p.z))?.push({ p: p.clone(), level })
      },
      (center) => distance(center) < Infinity,
    )
  }

  /** Point de la trame le plus proche. */
  const snap = (p: THREE.Vector3, chain: number, reach: number) => {
    let best: THREE.Vector3 | null = null
    let nearest = reach
    // Seuls les cubes touchés par la zone de recherche.
    const keys = new Set<number>()
    for (let k = 0; k < 8; k++) {
      keys.add(cellOf(p.x + (k & 1 ? reach : -reach), p.y + (k & 2 ? reach : -reach), p.z + (k & 4 ? reach : -reach)))
    }
    for (const key of keys) {
      for (const node of cells.get(key) ?? []) {
        if (node.level > chain) continue
        const d = node.p.distanceTo(p)
        if (d < nearest) {
          nearest = d
          best = node.p
        }
      }
    }
    return best
  }

  for (let chain = 0; chain <= finest; chain++) {
    const spacing = (HEX_SPACING * 2) / 2 ** chain
    const used = new Set<THREE.Vector3>()
    // Assez de positions intermédiaires pour ne sauter aucun point de la trame.
    const parts = Math.max(2, Math.ceil(BORDER_STEP / (spacing * 0.5)))
    for (const points of lines) {
      const path: { p: THREE.Vector3; t: number }[] = []
      const add = (p: THREE.Vector3, t: number) => {
        const node = snap(p, chain, spacing * 0.9)
        if (!node || node === path[path.length - 1]?.p) return
        // Coin inutile ou aller-retour : on relie directement les points voisins.
        while (path.length > 1 && path[path.length - 2].p.distanceTo(node) < spacing * 1.3) path.pop()
        if (path[path.length - 1]?.p !== node) path.push({ p: node, t })
      }
      points.forEach((p, i) => {
        add(p, i / (points.length - 1))
        for (let k = 1; k < parts && i < points.length - 1; k++) {
          add(between.lerpVectors(p, points[i + 1], k / parts).normalize(), (i + k / parts) / (points.length - 1))
        }
      })
      for (const { p, t } of path) {
        if (used.has(p)) continue
        used.add(p)
        out.position.push(...lifted(p))
        out.info.push(chain, t)
      }
      yield
    }
  }
  return toGeometry(out)
}
