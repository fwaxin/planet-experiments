import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import type { Polygon, MultiPolygon, Position } from 'geojson'
import landTopology from 'world-atlas/land-110m.json'
import { latLngToVector3 } from './geo'

type Ring = Position[]

interface IndexedPolygon {
  rings: Ring[] // [extérieur, ...trous]
  minLng: number
  minLat: number
  maxLng: number
  maxLat: number
}

const DEG = 180 / Math.PI

/**
 * Les anneaux qui traversent l'antiméridien sautent de +180° à -180°, ce qui
 * fausse un test planaire. On « déroule » les longitudes pour qu'elles soient
 * continues (ex. 178 → 181). Un anneau qui fait le tour complet (Antarctique)
 * entoure un pôle : on le referme en passant par ce pôle.
 */
function unwrapRing(ring: Ring): Ring {
  const out: Ring = [[ring[0][0], ring[0][1]]]
  for (let i = 1; i < ring.length; i++) {
    let lng = ring[i][0]
    const prev = out[i - 1][0]
    while (lng - prev > 180) lng -= 360
    while (lng - prev < -180) lng += 360
    out.push([lng, ring[i][1]])
  }
  const first = out[0]
  const last = out[out.length - 1]
  if (Math.abs(last[0] - first[0]) > 180) {
    const meanLat = out.reduce((s, p) => s + p[1], 0) / out.length
    const pole = meanLat < 0 ? -90 : 90
    out.push([last[0], pole], [first[0], pole], [first[0], first[1]])
  }
  return out
}

let polygonCache: IndexedPolygon[] | null = null

function indexPolygons(): IndexedPolygon[] {
  if (polygonCache) return polygonCache
  polygonCache = buildPolygons()
  return polygonCache
}

/**
 * Masque des terres en projection équirectangulaire (blanc = terre), aligné
 * sur les UV de THREE.SphereGeometry. Sert au shader de l'océan.
 */
export function drawLandMask(width = 2048, height = 1024): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#fff'
  const x = (lng: number) => ((lng + 180) / 360) * width
  const y = (lat: number) => ((90 - lat) / 180) * height
  for (const p of indexPolygons()) {
    // Les anneaux déroulés peuvent dépasser ±180° : on les redessine décalés.
    for (const shift of [-360, 0, 360]) {
      if (p.maxLng + shift < -180 || p.minLng + shift > 180) continue
      ctx.beginPath()
      for (const ring of p.rings) {
        ring.forEach(([lng, lat], i) => {
          if (i === 0) ctx.moveTo(x(lng + shift), y(lat))
          else ctx.lineTo(x(lng + shift), y(lat))
        })
        ctx.closePath()
      }
      ctx.fill('evenodd')
    }
  }
  return canvas
}

function buildPolygons(): IndexedPolygon[] {
  const topo = landTopology as unknown as Topology<{ land: GeometryCollection }>
  const geo = feature(topo, topo.objects.land)
  const features = 'features' in geo ? geo.features : [geo]
  const polygons: IndexedPolygon[] = []

  for (const f of features) {
    const g = f.geometry as Polygon | MultiPolygon | null
    if (!g) continue
    const list = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []
    for (const rawRings of list) {
      const rings = rawRings.map(unwrapRing)
      let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity
      for (const [lng, lat] of rings[0]) {
        if (lng < minLng) minLng = lng
        if (lng > maxLng) maxLng = lng
        if (lat < minLat) minLat = lat
        if (lat > maxLat) maxLat = lat
      }
      polygons.push({ rings, minLng, minLat, maxLng, maxLat })
    }
  }
  return polygons
}

let maskCache: HTMLCanvasElement | null = null

/** Masque des terres partagé (points + shader de l'océan), dessiné une seule fois. */
export function getLandMask(): HTMLCanvasElement {
  if (!maskCache) maskCache = drawLandMask(4096, 2048)
  return maskCache
}

/**
 * Copie floutée d'une carte équirectangulaire, en tenant compte de sa forme de
 * sphère : le flou « boucle » à la ligne de changement de date (bords gauche et
 * droit jointifs) et, aux pôles, reprend la carte en miroir au lieu de voir du
 * vide. Sans cela, les terres qui touchent 180° (Tchoukotka, Fidji) ou les pôles
 * passeraient pour des côtes.
 */
export function blurWrapped(src: HTMLCanvasElement, width: number, height: number, blurPx: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.filter = `blur(${blurPx}px)`
  for (const dx of [-width, 0, width]) {
    ctx.drawImage(src, dx, 0, width, height)
    // Miroirs au-dessus et en dessous (pôles). Avec l'axe vertical inversé,
    // y' ∈ [0, h] couvre la bande au-dessus de la carte, y' ∈ [-2h, -h] celle en dessous.
    ctx.save()
    ctx.scale(1, -1)
    ctx.drawImage(src, dx, 0, width, height)
    ctx.drawImage(src, dx, -2 * height, width, height)
    ctx.restore()
  }
  return canvas
}

let coastCache: HTMLCanvasElement | null = null

/**
 * Masque flouté des terres : ~0 au large, ~0,5 sur le littoral, ~1 à l'intérieur.
 * Sert à simuler des hauts-fonds près des côtes, une écume sur le littoral et à
 * affiner les points le long des côtes.
 */
export function getCoastMask(): HTMLCanvasElement {
  if (!coastCache) coastCache = blurWrapped(getLandMask(), 2048, 1024, 10)
  return coastCache
}

let shoreCache: HTMLCanvasElement | null = null

/**
 * Masque des terres légèrement flouté, à pleine résolution (~0,5° de rayon) :
 * rampe étroite autour du rivage. Sert aux vagues qui déferlent sur la côte,
 * sans déborder dans les détroits et les mers étroites.
 */
export function getShoreMask(): HTMLCanvasElement {
  if (!shoreCache) {
    const src = getLandMask()
    shoreCache = blurWrapped(src, src.width, src.height, 6)
  }
  return shoreCache
}

/** Lecteur de pixels (canal rouge, 0 à 1) d'un masque équirectangulaire. */
export function maskSampler(mask: HTMLCanvasElement) {
  const { width, height } = mask
  const pixels = mask.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data
  return (lat: number, lng: number) => {
    const px = Math.min(width - 1, Math.max(0, Math.floor(((lng + 180) / 360) * width)))
    const py = Math.min(height - 1, Math.max(0, Math.floor(((90 - lat) / 180) * height)))
    return pixels[(py * width + px) * 4] / 255
  }
}

const gridCache = new Map<number, Float32Array>()

/**
 * Positions (x, y, z sur la sphère unité) des points des continents : alignés sur
 * les parallèles (rangées décalées d'une demi-maille, comme un nid d'abeille), à
 * espacement constant, filtrés par le masque des terres.
 */
export function computeGridDots(rows: number): Float32Array {
  const cached = gridCache.get(rows)
  if (cached) return cached
  const isLand = maskSampler(getLandMask())
  const positions: number[] = []
  const v = latLngToVector3(0, 0)

  for (let r = 0; r < rows; r++) {
    const lat = 90 - ((r + 0.5) / rows) * 180
    const n = Math.max(1, Math.round(2 * rows * Math.cos(lat / DEG)))
    for (let i = 0; i < n; i++) {
      const lng = -180 + ((i + (r % 2) * 0.5) / n) * 360
      if (isLand(lat, lng) < 0.5) continue
      latLngToVector3(lat, lng, 1, v)
      positions.push(v.x, v.y, v.z)
    }
  }
  const layout = new Float32Array(positions)
  gridCache.set(rows, layout)
  return layout
}