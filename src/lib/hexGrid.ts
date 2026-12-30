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
/**
 * Dernier niveau, trop dense pour des continents entiers : abords des frontières.
 * 3 = un point tous les 12 km, 4 = tous les 6 km.
 */
export const HEX_FINEST = 3
/** Subdivisions par arête au niveau le plus fin (les niveaux s'emboîtent). */
const FREQUENCY = 75 * 2 ** HEX_FINEST
/** Angle entre deux sommets voisins de l'icosaèdre (rad). */
const EDGE = Math.atan(2)
/** Espacement (rad) des points quand les niveaux 0 et 1 sont affichés. */
export const HEX_SPACING = (EDGE / FREQUENCY) * 2 ** (HEX_FINEST - 1)

/**
 * Cinq trames d'orientations différentes se rejoignent à chacun des 12 sommets, ce qui
 * se voit. Cette rotation, trouvée par recherche, les place tous en mer, à plus de
 * 400 km des côtes.
 */
const ORIENTATION = new THREE.Quaternion(0.5481, 0.4792, 0.3022, 0.6153).normalize()

function icosahedron() {
  const t = (1 + Math.sqrt(5)) / 2
  const vertices = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map(([x, y, z]) => new THREE.Vector3(x, y, z).normalize().applyQuaternion(ORIENTATION))
  const faces = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ]
  return { vertices, faces }
}

/** Côté d'un bloc, en points du niveau demandé. */
const BLOCK = 8

/** Plus grand niveau contenant le nœud (i, j) : 0 = le plus espacé. */
const levelOf = (i: number, j: number) => {
  const steps = i | j
  for (let level = 0; level < HEX_FINEST; level++) if (steps % 2 ** (HEX_FINEST - level) === 0) return level
  return HEX_FINEST
}

/**
 * Parcourt les points situés sur les terres pour les niveaux `from` à `to`, une face
 * de l'icosaèdre par étape (le niveau fin est long : l'appelant peut l'étaler).
 * `near` limite le parcours : appelé au centre de chaque bloc, il écarte les blocs inutiles.
 */
export function* hexDots(
  from: number,
  to: number,
  visit: (direction: THREE.Vector3, lat: number, lng: number, level: number) => void,
  near?: (center: THREE.Vector3) => boolean,
): Generator<void> {
  const isLand = maskSampler(getLandMask())
  const { vertices, faces } = icosahedron()
  const step = 2 ** (HEX_FINEST - to)
  const p = new THREE.Vector3()
  // Les arêtes et sommets appartiennent à plusieurs faces : à ne compter qu'une fois.
  const seen = new Set<string>()
  // Interpolation sphérique : évite des points plus serrés aux sommets qu'au centre des faces.
  const weight = Array.from({ length: FREQUENCY + 1 }, (_, i) => Math.sin((i / FREQUENCY) * EDGE))
  for (const [a, b, c] of faces) {
    const place = (i: number, j: number) =>
      p
        .set(0, 0, 0)
        .addScaledVector(vertices[a], weight[i])
        .addScaledVector(vertices[b], weight[j])
        .addScaledVector(vertices[c], weight[Math.max(0, FREQUENCY - i - j)])
        .normalize()
    // Sans filtre, un seul bloc par face.
    const block = near ? BLOCK * step : FREQUENCY + 1
    for (let bi = 0; bi <= FREQUENCY; bi += block) {
      for (let bj = 0; bj <= FREQUENCY - bi; bj += block) {
        if (near && !near(place(Math.min(bi + block / 2, FREQUENCY), Math.min(bj + block / 2, FREQUENCY)))) continue
        for (let i = bi; i < bi + block && i <= FREQUENCY; i += step) {
          for (let j = bj; j < bj + block && j <= FREQUENCY - i; j += step) {
            const level = levelOf(i, j)
            if (level < from || level > to) continue
            place(i, j)
            const { lat, lng } = vector3ToLatLng(p)
            if (isLand(lat, lng) < 0.5) continue
            if (i === 0 || j === 0 || i + j === FREQUENCY) {
              const key = `${Math.round(p.x * 2e4)},${Math.round(p.y * 2e4)},${Math.round(p.z * 2e4)}`
              if (seen.has(key)) continue
              seen.add(key)
            }
            visit(p, lat, lng, level)
          }
        }
      }
      if (near) yield
    }
    yield
  }
}
