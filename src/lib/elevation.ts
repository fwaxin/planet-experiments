/**
 * Carte d'altitude du monde (niveaux de gris, équirectangulaire 2048 × 1024 :
 * noir = niveau de la mer, blanc = plus hauts sommets / calottes glaciaires).
 * Source : données topographiques de la NASA, via l'exemple du paquet three-globe.
 */
import { blurWrapped } from './dots'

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
