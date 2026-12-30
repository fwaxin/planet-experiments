import { Canvas } from '@react-three/fiber'
import { Suspense, useCallback, useMemo, useState } from 'react'
import type { GraphicsSettings } from '../../hooks/useGraphicsSettings'
import type { Stop } from '../../hooks/useItinerary'
import type { TrackedFlight } from '../../hooks/useFlightTracking'
import type { GlobeLayout } from '../../hooks/useGlobeLayout'
import type { LatLng } from '../../lib/geo'
import type { AirTraffic as Traffic, TrafficPlane } from '../../flights'
import { AirTraffic } from './AirTraffic'
import { Atmosphere } from './Atmosphere'
import { Borders } from './Borders'
import { CameraRig, type FocusRequest } from './CameraRig'
import { CityMarkers } from './CityMarkers'
import { Clouds } from './Clouds'
import { DottedEarth } from './DottedEarth'
import { FlightArcs } from './FlightArcs'
import { FrameLoop } from './FrameLoop'
import { LiveFlight } from './LiveFlight'
import { Sky } from './Sky'
import { UserMarker } from './UserMarker'

interface Props {
  stops: Stop[]
  /** Vol suivi en direct (affiché à la place du circuit). */
  flight: TrackedFlight | null
  /** Tous les avions en vol, ou null si masqués. */
  traffic: Traffic | null
  onSelectPlane: (plane: TrafficPlane) => void
  focus: FocusRequest | null
  layout: GlobeLayout
  /** Position de l'utilisateur (centre par défaut sans étape). */
  home: LatLng | null
  graphics: GraphicsSettings
}

export function Globe({ stops, flight, traffic, onSelectPlane, focus, layout, home, graphics }: Props) {
  // Cadrage d'un vol sur sa première position : la caméra ne bouge pas à chaque mesure.
  const firstFix = flight?.firstFix
  const route = flight?.route
  const locations = useMemo(() => {
    if (!firstFix) return stops.map((s) => s.place)
    return route ? [route.origin, firstFix, route.destination] : [firstFix]
  }, [stops, firstFix, route])
  const borders = graphics.bordersEnabled ? graphics.borders : null
  const [denseReady, setDenseReady] = useState(false)
  const onDenseReady = useCallback(() => setDenseReady(true), [])
  return (
    <Canvas
      camera={{ fov: 45, near: 0.1, far: 200, position: [0, 0, layout.distance] }}
      // Résolution plafonnée à 1,5× sur écran haute densité : les shaders (océan,
      // nuages) coûtent par pixel, et la différence avec 2× est à peine visible.
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true }}
      // Rendu piloté par FrameLoop, qui limite la cadence.
      frameloop="never"
    >
      <FrameLoop graphics={graphics} />
      {/* Couleurs : palette Ambre (valeur par défaut de PaletteContext). */}
      <Suspense fallback={null}>
        <Sky />
        <DottedEarth oceanQuality={graphics.ocean} cloudShadows={graphics.cloudsEnabled} denseBorders={borders === 'dense'} onDenseReady={onDenseReady} />
        <Borders style={borders} denseReady={denseReady} />
        {graphics.cloudsEnabled && <Clouds quality={graphics.clouds} />}
        <Atmosphere />
        <CityMarkers stops={stops} />
        <FlightArcs stops={stops} />
        {traffic && <AirTraffic traffic={traffic} tracked={flight?.callsign ?? null} onSelect={onSelectPlane} />}
        {flight && <LiveFlight key={flight.callsign} flight={flight} />}
        {home && <UserMarker position={home} />}
      </Suspense>
      <CameraRig locations={locations} focus={focus} layout={layout} home={home} />
    </Canvas>
  )
}
