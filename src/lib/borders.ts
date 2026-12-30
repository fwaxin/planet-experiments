import type { Position } from 'geojson'
import * as THREE from 'three'
import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import { getLandMask, maskSampler } from './dots'
import { latLngToVector3, slerpUnit, vector3ToLatLng } from './geo'

// Frontières des pays (Natural Earth, via world-atlas). Chargées à la demande : carte
// 1:50 M, assez précise pour les petits pays. La carte 1:110 M, celle des continents
// du globe, sert à prolonger les tracés jusqu'au rivage affiché.

type World = Topology<{ countries: GeometryCollection<{ name: string }> }>
type Country = World['objects']['countries']['geometries'][number]

/** Distance entre deux points d'un tracé : 12 km sur Terre (rad). */
export const BORDER_STEP = 12 / 6371

const keyOf = (country: Country) => String(country.id ?? (country.properties as { name?: string } | undefined)?.name)

/** Pays bordant chaque arc de la topologie. */
function arcOwners(world: World, indexOf: (country: Country) => number): number[][] {
  const owners: number[][] = world.arcs.map(() => [])
  for (const country of world.objects.countries.geometries) {
    if (country.type !== 'Polygon' && country.type !== 'MultiPolygon') continue
    const index = indexOf(country)
    if (index < 0) continue
    const arcs = (country.arcs as number[][] | number[][][]).flat(2) as number[]
    for (const arc of arcs) {
      const list = owners[arc < 0 ? ~arc : arc]
      if (!list.includes(index)) list.push(index)
    }
  }
  return owners
}

/** Points espacés de BORDER_STEP le long d'une ligne, extrémités comprises. */
function resample(line: Position[]): THREE.Vector3[] {
  const points: THREE.Vector3[] = []
  let next = 0 // distance restante avant le prochain point
  for (let i = 1; i < line.length; i++) {
    const from = latLngToVector3(line[i - 1][1], line[i - 1][0], 1)
    const to = latLngToVector3(line[i][1], line[i][0], 1)
    const length = from.angleTo(to)
    for (; next < length; next += BORDER_STEP) points.push(slerpUnit(from, to, next / length))
    next -= length
    if (i === line.length - 1) points.push(to)
  }
  return points
}

/** Découpe une ligne là où elle sort des continents affichés. */
function onLand(points: THREE.Vector3[], isLand: (lat: number, lng: number) => number): THREE.Vector3[][] {
  const parts: THREE.Vector3[][] = [[]]
  for (const p of points) {
    const { lat, lng } = vector3ToLatLng(p)
    if (isLand(lat, lng) >= 0.5) parts[parts.length - 1].push(p)
    else if (parts[parts.length - 1].length > 0) parts.push([])
  }
  return parts.filter((part) => part.length > 1)
}

const arcLine = (world: World, arc: number): Position[] =>
  (feature(world, { type: 'LineString', arcs: [arc] }).geometry as { coordinates: Position[] }).coordinates

const distance = ([x1, y1]: Position, [x2, y2]: Position) =>
  Math.hypot((x2 - x1) * Math.cos(THREE.MathUtils.degToRad((y1 + y2) / 2)), y2 - y1)

/** Lignes entre deux pays, avec leurs extrémités libres (embouchures, côtes). */
function sharedLines(world: World, indexOf: (country: Country) => number) {
  const lines: { line: Position[]; a: number; b: number }[] = []
  arcOwners(world, indexOf).forEach(([a, b], arc) => {
    if (a !== undefined && b !== undefined) lines.push({ line: arcLine(world, arc), a, b })
  })
  const uses = new Map<string, number>()
  const keyAt = (position: Position) => position.map((v) => v.toFixed(3)).join()
  for (const { line } of lines) {
    for (const end of [line[0], line[line.length - 1]]) uses.set(keyAt(end), (uses.get(keyAt(end)) ?? 0) + 1)
  }
  return { lines, isFree: (position: Position) => uses.get(keyAt(position)) === 1 }
}

/** Écart maximal entre les côtes des deux cartes (degrés). */
const MAX_GAP = 4

/**
 * Suite d'un tracé détaillé jusqu'au rivage affiché. Les grands estuaires (Río de la
 * Plata, Congo) sont de la mer sur la carte détaillée mais de la terre sur l'autre :
 * le tracé s'y arrêterait en pleine terre. On suit alors celui de la carte simplifiée.
 * `start` est l'autre bout du tracé : une côte plus proche de lui n'est pas la bonne, on
 * reviendrait sur ses pas (Égypte–Israël, d'Eilat à Gaza).
 */
function tailToCoast(end: Position, start: Position, coarseLines: Position[][]): Position[] {
  let best: Position[] = []
  let nearest = MAX_GAP
  for (const line of coarseLines) {
    const coast = line[line.length - 1]
    const gap = distance(end, coast)
    if (gap >= nearest || gap > distance(start, coast)) continue
    nearest = gap
    const from = line.reduce((min, p, i) => (distance(p, end) < distance(line[min], end) ? i : min), 0)
    best = line.slice(from).filter((p) => distance(p, coast) < gap)
  }
  return best
}

/** Tracés entre pays : pour chacun, des points régulièrement espacés sur la sphère unité. */
function build(detailed: World, coarse: World): THREE.Vector3[][] {
  const indices = new Map(detailed.objects.countries.geometries.map((country, i) => [keyOf(country), i]))
  const indexOf = (country: Country) => indices.get(keyOf(country)) ?? -1
  const isLand = maskSampler(getLandMask())
  const simple = sharedLines(coarse, indexOf)
  const fine = sharedLines(detailed, indexOf)
  return fine.lines.flatMap(({ line, a, b }) => {
    // Tracés simplifiés entre les deux mêmes pays, orientés vers la côte.
    const toCoast = simple.lines
      .filter((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a))
      .flatMap((l) => [l.line, [...l.line].reverse()])
      .filter((l) => simple.isFree(l[l.length - 1]))
    const full = [...line]
    if (fine.isFree(line[line.length - 1])) full.push(...tailToCoast(line[line.length - 1], line[0], toCoast))
    if (fine.isFree(line[0])) full.unshift(...tailToCoast(line[0], line[line.length - 1], toCoast).reverse())
    return onLand(resample(full), isLand)
  })
}

/** Étendue minimale (rad, 45 km) d'un ensemble de tracés dessiné sur la grille des continents. */
const MIN_EXTENT = 45 / 6371

/**
 * Écarte les tracés isolés trop petits pour la grille (Vatican, Saint-Marin, enclaves de
 * Ferghana) : ils s'y réduiraient à un point lumineux. Les tracés qui se touchent comptent
 * ensemble : les tronçons courts d'une longue frontière restent.
 */
export function gridLines(lines: THREE.Vector3[][]): THREE.Vector3[][] {
  const groups: THREE.Vector3[][][] = []
  const touching = (a: THREE.Vector3[], b: THREE.Vector3[]) =>
    [a[0], a[a.length - 1]].some((p) => [b[0], b[b.length - 1]].some((q) => p.distanceTo(q) < BORDER_STEP / 4))
  for (const line of lines) {
    const joined = groups.filter((group) => group.some((other) => touching(line, other)))
    for (const group of joined) groups.splice(groups.indexOf(group), 1)
    groups.push([line, ...joined.flat()])
  }
  return groups
    .filter((group) => {
      const size = new THREE.Box3().setFromPoints(group.flat()).getSize(new THREE.Vector3())
      return size.length() >= MIN_EXTENT
    })
    .flat()
}

let promise: Promise<THREE.Vector3[][]> | null = null

/** Charge et prépare les frontières une seule fois ; un échec pourra être retenté. */
export function loadBorders(): Promise<THREE.Vector3[][]> {
  promise ??= Promise.all([import('world-atlas/countries-50m.json'), import('world-atlas/countries-110m.json')])
    .then(([detailed, coarse]) => build(detailed.default as unknown as World, coarse.default as unknown as World))
    .catch((error: unknown) => {
      promise = null
      throw error
    })
  return promise
}
