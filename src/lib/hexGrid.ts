import { getLandMask, maskSampler } from './dots'
import { vector3ToLatLng } from './geo'
import * as THREE from 'three'

/**
 * Grille en nid d'abeille sur toute la sphère : un icosaèdre dont chaque face est
 * subdivisée. L'espacement est presque égal partout, sans rangées ni cassures.
 *
 * Les points sont rangés en trois niveaux emboîtés, chacun deux fois plus serré que
 * le précédent : passer de l'un à l'autre ajoute des points sans déplacer les autres.
 */
export const HEX_LEVELS = 3
/** Subdivisions par arête au niveau le plus fin (multiple de 4 : les niveaux s'emboîtent). */
const FREQUENCY = 300
/** Angle entre deux sommets voisins de l'icosaèdre (rad). */
const EDGE = Math.atan(2)
/** Espacement (rad) des points quand les niveaux 0 et 1 sont affichés. */
export const HEX_SPACING = (EDGE / FREQUENCY) * 2

function icosahedron() {
  const t = (1 + Math.sqrt(5)) / 2
  const vertices = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(([x, y, z]) => new THREE.Vector3(x, y, z).normalize())
  const faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ]
  return { vertices, faces }
}

/** Plus grand niveau contenant le nœud (i, j) : 0 = le plus espacé. */
const levelOf = (i: number, j: number) => ((i | j) % 4 === 0 ? 0 : (i | j) % 2 === 0 ? 1 : 2)

/**
 * Parcourt les points situés sur les terres pour les niveaux `from` à `to`, une face
 * de l'icosaèdre par étape (le niveau fin est long : l'appelant peut l'étaler).
 */
export function* hexDots(
  from: number,
  to: number,
  visit: (direction: THREE.Vector3, lat: number, lng: number, level: number) => void,
): Generator<void> {
  const isLand = maskSampler(getLandMask())
  const { vertices, faces } = icosahedron()
  const step = 2 ** (HEX_LEVELS - 1 - to)
  const p = new THREE.Vector3()
  // Les arêtes et sommets appartiennent à plusieurs faces : à ne compter qu'une fois.
  const seen = new Set<string>()
  // Interpolation sphérique : évite des points plus serrés aux sommets qu'au centre des faces.
  const weight = Array.from({ length: FREQUENCY + 1 }, (_, i) => Math.sin((i / FREQUENCY) * EDGE))
  for (const [a, b, c] of faces) {
    for (let i = 0; i <= FREQUENCY; i += step) {
      for (let j = 0; j <= FREQUENCY - i; j += step) {
        const level = levelOf(i, j)
        if (level < from || level > to) continue
        const k = FREQUENCY - i - j
        p.set(0, 0, 0)
          .addScaledVector(vertices[a], weight[i])
          .addScaledVector(vertices[b], weight[j])
          .addScaledVector(vertices[c], weight[k])
          .normalize()
        const { lat, lng } = vector3ToLatLng(p)
        if (isLand(lat, lng) < 0.5) continue
        if (i === 0 || j === 0 || k === 0) {
          const key = `${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)},${Math.round(p.z * 1e4)}`
          if (seen.has(key)) continue
          seen.add(key)
        }
        visit(p, lat, lng, level)
      }
    }
    yield
  }
}
