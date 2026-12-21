import { Stars } from '@react-three/drei'
import { Canvas } from '@react-three/fiber'
import { Suspense, useMemo } from 'react'
import type { GraphicsSettings } from '../../hooks/useGraphicsSettings'
import type { Stop } from '../../hooks/useItinerary'
import type { GlobeLayout } from '../../hooks/useGlobeLayout'
import type { LatLng } from '../../lib/geo'
import { Atmosphere } from './Atmosphere'
import { Backdrop } from './Backdrop'
import { CameraRig, type FocusRequest } from './CameraRig'
import { CityMarkers } from './CityMarkers'
import { Clouds } from './Clouds'
import { DottedEarth } from './DottedEarth'
import { FlightArcs } from './FlightArcs'
import { UserMarker } from './UserMarker'

interface Props {
  stops: Stop[]
  focus: FocusRequest | null
  layout: GlobeLayout
  /** Position de l'utilisateur (centre par défaut sans étape). */
  home: LatLng | null
  graphics: GraphicsSettings
}

export function Globe({ stops, focus, layout, home, graphics }: Props) {
  const locations = useMemo(() => stops.map((s) => s.place), [stops])
  return (
    <Canvas
      camera={{ fov: 45, near: 0.1, far: 200, position: [0, 0, layout.distance] }}
      // Résolution plafonnée à 1,5× sur écran haute densité : les shaders (océan,
      // nuages) coûtent par pixel, et la différence avec 2× est à peine visible.
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true }}
    >
      {/* Couleurs : palette Ambre (valeur par défaut de PaletteContext). */}
      <Suspense fallback={null}>
        <Backdrop />
        <Stars radius={60} depth={40} count={2500} factor={2} saturation={0} fade speed={0.2} />
        <DottedEarth oceanQuality={graphics.ocean} cloudShadows={graphics.cloudsEnabled} />
        {graphics.cloudsEnabled && <Clouds quality={graphics.clouds} />}
        <Atmosphere />
        <CityMarkers stops={stops} />
        <FlightArcs stops={stops} />
        {home && <UserMarker position={home} />}
      </Suspense>
      <CameraRig locations={locations} focus={focus} layout={layout} home={home} />
    </Canvas>
  )
}
