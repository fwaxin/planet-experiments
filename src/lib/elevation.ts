/**
 * Carte d'altitude du monde (niveaux de gris, équirectangulaire 2048 × 1024 :
 * noir = niveau de la mer, blanc = plus hauts sommets / calottes glaciaires).
 * Source : données topographiques de la NASA, via l'exemple du paquet three-globe.
 */
import { blurWrapped, getLandMask, maskSampler } from './dots'

const URL =`${import.meta.env.BASE_URL}textures/earth-topology.png`

export interface Elevation {
  canvas: HTMLCanvasElement
  /** Altitude (0 à 1) en un point. */
  sample: (lat: number, lng: number) => number
  /** Carte adoucie (1024 × 512) qui déforme le sol des continents. */
  reliefCanvas: HTMLCanvasElement
  /**
   * Altitude maximale de la carte adoucie autour d'un point, sur environ une maille
   * du sol : le sol, interpolé entre ses sommets, ne dépasse jamais cette valeur.
   */
  reliefMax: (lat: number, lng: number) => number
}

const RELIEF_W = 1024
const RELIEF_H = 512
/** Rayon de recherche (pixels de la carte adoucie) ≈ une maille du sol (512 × 256). */
const RELIEF_REACH = 2

/** Relief exagéré : altitude max → hauteur au-dessus de la surface (sphère unité). */
export const RELIEF_LIFT = 0.022

/** Le sol en relief (option de test) monte à cette fraction de la hauteur des points. */
export const GROUND_RELIEF = 0.8

/** Mailles du sol en longitude (deux fois moins en latitude). */
export const GROUND_SEGMENTS = 512

/**
 * Hauteur exacte du sol affiché (0 à 1, avant RELIEF_LIFT) : même calcul que le shader
 * du sol aux sommets de son maillage, puis interpolation entre eux. Un objet posé à
 * cette hauteur touche le sol, y compris là où il redescend vers la mer.
 */
export function groundSampler(elevation: Elevation): (lat: number, lng: number) => number {
  const relief = maskSampler(elevation.reliefCanvas)
  const land = maskSampler(getLandMask())
  const columns = GROUND_SEGMENTS
  const rows = GROUND_SEGMENTS / 2
  const cell = 360 / columns
  // Un sommet tombe entre quatre pixels : même moyenne que le filtrage du GPU.
  const between = (sample: typeof relief, lat: number, lng: number, pixel: number) => {
    const west = lng - pixel < -180 ? lng - pixel + 360 : lng - pixel
    return (
      (sample(lat + pixel, west) + sample(lat + pixel, lng + pixel) + sample(lat - pixel, west) + sample(lat - pixel, lng + pixel)) / 4
    )
  }
  const heights = new Float32Array((columns + 1) * (rows + 1))
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= columns; i++) {
      const lat = 90 - j * cell
      const lng = (i % columns) * cell - 180
      heights[j * (columns + 1) + i] =
        GROUND_RELIEF * Math.sqrt(between(relief, lat, lng, 180 / RELIEF_W)) * between(land, lat, lng, 180 / getLandMask().width)
    }
  }
  return (lat, lng) => {
    const x = (lng + 180) / cell
    const y = (90 - lat) / cell
    const i = Math.min(columns - 1, Math.max(0, Math.floor(x)))
    const j = Math.min(rows - 1, Math.max(0, Math.floor(y)))
    const fx = x - i
    const fy = y - j
    const at = (dx: number, dy: number) => heights[(j + dy) * (columns + 1) + i + dx]
    const top = at(0, 0) + (at(1, 0) - at(0, 0)) * fx
    const bottom = at(0, 1) + (at(1, 1) - at(0, 1)) * fx
    return top + (bottom - top) * fy
  }
}

/**
 * Hauteur (0 à 1, avant RELIEF_LIFT) d'un objet posé sur les continents : celle du
 * relief, mais jamais sous le sol en relief, qui ne dépasse pas le maximum local
 * de la carte adoucie (il est interpolé entre les sommets de son maillage).
 */
export function surfaceLift(elevation: Elevation, lat: number, lng: number): number {
  return Math.max(Math.sqrt(elevation.sample(lat, lng)), GROUND_RELIEF * Math.sqrt(elevation.reliefMax(lat, lng)))
}

/** Rayon (sphère unité) où poser un marqueur pour qu'il reste au-dessus des points et du sol. */
export function markerRadius(elevation: Elevation, lat: number, lng: number): number {
  return 1.004 + surfaceLift(elevation, lat, lng) * RELIEF_LIFT
}

let promise: Promise<Elevation> | null = null

/** Charge la carte une seule fois ; promesse partagée (utilisable avec `use()`). */
export function loadElevation(): Promise<Elevation> {
  if (promise) return promise
  promise = new Promise<Elevation>((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(img, 0, 0)
      const { width, height } = canvas
      const pixels = ctx.getImageData(0, 0, width, height).data
      // Moyenne 3 × 3 : la carte est bruitée à l'échelle du pixel.
      const at = (x: number, y: number) => pixels[(Math.min(height - 1, Math.max(0, y)) * width + ((x + width) % width)) * 4]
      const sample = (lat: number, lng: number) => {
        const px = Math.floor(((lng + 180) / 360) * width)
        const py = Math.floor(((90 - lat) / 180) * height)
        let sum = 0
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += at(px + dx, py + dy)
        return sum / (9 * 255)
      }

      // Carte adoucie pour le sol : la carte brute est bruitée au pixel près, ce qui
      // donnerait un sol hérissé entre les sommets du maillage.
      // Flou qui boucle à 180° (pas de couture sur la Tchoukotka ni les Fidji).
      const reliefCanvas = blurWrapped(canvas, RELIEF_W, RELIEF_H, 2)
      const relief = reliefCanvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, RELIEF_W, RELIEF_H).data
      const reliefMax = (lat: number, lng: number) => {
        const px = Math.floor(((lng + 180) / 360) * RELIEF_W)
        const py = Math.floor(((90 - lat) / 180) * RELIEF_H)
        let max = 0
        for (let dy = -RELIEF_REACH; dy <= RELIEF_REACH; dy++) {
          const y = Math.min(RELIEF_H - 1, Math.max(0, py + dy))
          for (let dx = -RELIEF_REACH; dx <= RELIEF_REACH; dx++) {
            const x = (px + dx + RELIEF_W) % RELIEF_W
            max = Math.max(max, relief[(y * RELIEF_W + x) * 4])
          }
        }
        return max / 255
      }
      resolve({ canvas, sample, reliefCanvas, reliefMax })
    }
    img.onerror = () => reject(new Error(`Carte d'altitude introuvable : ${URL}`))
    img.src = URL
  })
  return promise
}

/** Échelle d'un marqueur : réduit de près, pour ne pas envahir l'écran au zoom maximal. */
export const markerScale = (cameraDistance: number) => Math.min(1, cameraDistance / 0.5)
