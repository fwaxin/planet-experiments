import { OrbitControls } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useRef } from 'react'
import * as THREE from 'three'
import type { GlobeLayout, ScreenOffset } from '../../hooks/useGlobeLayout'
import type { LatLng } from '../../lib/geo'
import { frameLocations, latLngToVector3, slerpUnit } from '../../lib/geo'

export interface FocusRequest extends LatLng {
  /** Change à chaque demande pour pouvoir recentrer sur la même ville. */
  nonce: number
  /** Distance de la caméra au centre du globe ; inchangée si absente. */
  distance?: number
}

interface Props {
  /** Étapes du circuit : la caméra se recadre à chaque changement. */
  locations: LatLng[]
  /** Recentrage ponctuel demandé (clic sur une étape). */
  focus: FocusRequest | null
  layout: GlobeLayout
  /** Position de l'utilisateur : centre de la vue tant qu'aucune étape n'est choisie. */
  home: LatLng | null
}

const INITIAL_VIEW: LatLng = { lat: 38, lng: 12 }
/** Au repos, on vise un peu au sud : le point visé apparaît au-dessus du centre du globe (partie visible). */
const LOOK_BELOW_DEG = 12
const ANIM_SPEED = 2.6
/** Amortissement de la rotation, par image à 60 images/s. */
const DAMPING = 0.08
/** Étalement (rad) au-delà duquel on ne cherche plus à tout faire tenir (points derrière la planète). */
const MAX_SPREAD = 1.35
/** Marge d'altitude pour inclure le sommet des arcs dans le cadrage. */
const ARC_MARGIN = 1.06
const MAX_DISTANCE = 7
const LABEL_MARGIN = 110

function viewDirection(target: LatLng, tilt: number): THREE.Vector3 {
  const lat = THREE.MathUtils.clamp(target.lat - LOOK_BELOW_DEG * tilt, -80, 80)
  return latLngToVector3(lat, target.lng, 1)
}

/**
 * Pas de rotation automatique : la caméra se recadre sur le circuit au fil
 * des choix. Le cadrage se fait en pixels à l'écran :
 * - circuit compact → le globe reste en bas à droite (gros plan rogné) ;
 * - circuit étalé → le globe glisse vers la zone libre et recule juste assez
 *   pour que toutes les étapes (et les arcs) tiennent dans `fitRadius`.
 */
export function CameraRig({ locations, focus, layout, home }: Props) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera
  const size = useThree((s) => s.size)

  const targetDir = useRef<THREE.Vector3 | null>(null)
  const targetDist = useRef<number | null>(null)
  const offset = useRef<ScreenOffset>({ ...layout.idle })
  const targetOffset = useRef<ScreenOffset>({ ...layout.idle })

  const applyOffset = () => {
    const { width, height } = size
    camera.setViewOffset(width, height, -offset.current.x, -offset.current.y, width, height)
    camera.updateProjectionMatrix()
  }

  // Vue initiale.
  useLayoutEffect(() => {    camera.position.copy(viewDirection(INITIAL_VIEW, 1).multiplyScalar(layout.distance))
    camera.lookAt(0, 0, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seulement au montage
  }, [])

  // Le décalage dépend de la taille du canvas : on le réapplique au redimensionnement.
  useLayoutEffect(applyOffset)

  // Recadrage à chaque changement d'étapes (ou de mise en page).
  useEffect(() => {
    if (locations.length === 0) {
      targetOffset.current = { ...layout.idle }
      targetDist.current = layout.distance
      // Sans étape : on centre sur la position de l'utilisateur si elle est connue.
      if (home) targetDir.current = viewDirection(home, 1)
      return
    }
    const frame = frameLocations(locations)
    const center = frame?.center ?? locations[locations.length - 1]
    const spread = Math.min(frame?.spread ?? MAX_SPREAD, MAX_SPREAD)

    // 0 = circuit compact (placement artistique), 1 = circuit étalé (zone libre).
    const blend = THREE.MathUtils.smoothstep(spread, 0.15, 0.6)
    const off = {
      x: THREE.MathUtils.lerp(layout.idle.x, layout.focus.x, blend),
      y: THREE.MathUtils.lerp(layout.idle.y, layout.focus.y, blend),
    }
    targetOffset.current = off
    targetDir.current = viewDirection(center, 1 - blend)

    // Rayon réellement disponible autour du centre du circuit à l'écran
    // (le centre n'est pas forcément au milieu de la zone libre).
    const pxPerUnit = size.height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    const cx = size.width / 2 + off.x
    // Au repos, le circuit est affiché au-dessus du centre du globe (LOOK_BELOW_DEG).
    const lift = Math.sin(THREE.MathUtils.degToRad(LOOK_BELOW_DEG * (1 - blend))) * (pxPerUnit / layout.distance)
    const cy = size.height / 2 + off.y - lift
    const { left, top, right, bottom } = layout.bounds
    // Marge pour les étiquettes des villes (affichées à droite des marqueurs).
    const available = Math.min(cx - left, right - LABEL_MARGIN - cx, cy - top, bottom - cy) * 0.92
    const radius = Math.max(80, Math.min(layout.fitRadius, available))

    // Distance pour qu'un point à `spread` radians du centre tienne dans ce rayon :
    // r·sin(s) / (d − r·cos(s)) ≤ T, avec T la tangente correspondant au rayon.
    const T = radius / pxPerUnit
    const r = spread > 0 ? ARC_MARGIN : 1
    const fit = r * Math.cos(spread) + (r * Math.sin(spread)) / T
    targetDist.current = THREE.MathUtils.clamp(fit, layout.distance, MAX_DISTANCE)
  }, [locations, layout, size.width, size.height, camera, home])

  // Recentrage explicite sur une étape.
  useEffect(() => {
    if (!focus) return
    targetDir.current = latLngToVector3(focus.lat, focus.lng, 1)
    if (focus.distance) targetDist.current = focus.distance
  }, [focus])

  useFrame(({ controls }, delta) => {
    // OrbitControls amortit par image : on ramène l'inertie à une durée fixe, quelle que soit la cadence.
    if (controls) (controls as unknown as { dampingFactor: number }).dampingFactor = 1 - (1 - DAMPING) ** (delta * 60)

    const k = 1 - Math.exp(-Math.min(delta, 0.1) * ANIM_SPEED)

    // Décalage du globe à l'écran.
    const o = offset.current
    const to = targetOffset.current
    if (Math.abs(o.x - to.x) > 0.5 || Math.abs(o.y - to.y) > 0.5) {
      o.x += (to.x - o.x) * k
      o.y += (to.y - o.y) * k
      applyOffset()
    }

    // Orientation et distance.
    const dir = targetDir.current
    const dist = targetDist.current
    if (!dir && dist === null) return
    const current = camera.position.clone().normalize()
    let distance = camera.position.length()
    if (dir) {
      if (current.angleTo(dir) < 0.001) targetDir.current = null
      else slerpUnit(current, dir, k, current).normalize()
    }
    if (dist !== null) {
      if (Math.abs(distance - dist) < 0.002) targetDist.current = null
      distance += (dist - distance) * k
    }
    camera.position.copy(current.multiplyScalar(distance))
    // Après OrbitControls (-1), avant les nuages (0) : ils sont calculés hors écran
    // et doivent voir la caméra définitive de l'image.
  }, -0.5)

  return (
    <OrbitControls
      makeDefault
      enablePan={false}
      enableDamping
      dampingFactor={DAMPING}
      // Proportionnelle à l'altitude : de près, le sol suit le pointeur au lieu de filer.
      rotateSpeed={0.45}
      onChange={(e) => {
        const controls = e?.target
        if (controls) controls.rotateSpeed = 0.45 * Math.min(1, (camera.position.length() - 1) / 0.8)
      }}
      zoomSpeed={0.6}
      minDistance={1.18}
      maxDistance={8}
      onStart={() => {
        // L'utilisateur reprend la main : on interrompt le recadrage.
        targetDir.current = null
        targetDist.current = null
      }}
    />
  )
}
