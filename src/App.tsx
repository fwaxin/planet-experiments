import { useMemo, useState } from 'react'
import { FlightPanel } from './components/Flight/FlightPanel'
import type { FocusRequest } from './components/Globe/CameraRig'
import { Globe } from './components/Globe/Globe'
import { CityAutocomplete } from './components/Itinerary/CityAutocomplete'
import { StopList } from './components/Itinerary/StopList'
import { SettingsMenu } from './components/Settings/SettingsMenu'
import { useAirTraffic } from './hooks/useAirTraffic'
import { useFlightTracking } from './hooks/useFlightTracking'
import { useItinerary, type Stop } from './hooks/useItinerary'
import { useGlobeLayout } from './hooks/useGlobeLayout'
import { useGraphicsSettings } from './hooks/useGraphicsSettings'
import { useUserLocation } from './hooks/useUserLocation'
import { formatKm } from './lib/format'
import { haversineKm, type LatLng } from './lib/geo'
import './App.css'

type Tab = 'circuit' | 'flight'
const TABS: { id: Tab; label: string }[] = [
  { id: 'circuit', label: 'Circuit' },
  { id: 'flight', label: 'Vol en direct' },
]
/** Vue rapprochée : un avion de ligne y avance d'environ un pixel toutes les cinq secondes. */
const PLANE_VIEW_DISTANCE = 1.25
const NO_STOPS: Stop[] = []

export default function App() {
  const [tab, setTab] = useState<Tab>('circuit')
  const { stops, add, remove, move, clear } = useItinerary()
  const [focus, setFocus] = useState<FocusRequest | null>(null)
  const tracking = useFlightTracking(tab === 'flight')
  const [showTraffic, setShowTraffic] = useState(true)
  const trafficVisible = tab === 'flight' && showTraffic
  const air = useAirTraffic(trafficVisible)
  const layout = useGlobeLayout()
  const home = useUserLocation()
  const [graphics, setGraphics] = useGraphicsSettings()

  const focusOn = (at: LatLng, distance?: number) =>
    setFocus({ lat: at.lat, lng: at.lng, distance, nonce: Date.now() })

  const totalKm = useMemo(
    () => stops.reduce((sum, s, i) => (i ? sum + haversineKm(stops[i - 1].place, s.place) : 0), 0),
    [stops],
  )

  return (
    <div className="app">
      <div className="globe-layer">
        <Globe
          stops={tab === 'circuit' ? stops : NO_STOPS}
          flight={tab === 'flight' ? tracking.flight : null}
          traffic={trafficVisible ? air.traffic : null}
          onSelectPlane={tracking.trackPlane}
          focus={focus}
          layout={layout}
          home={home}
          graphics={graphics}
        />
      </div>

      <SettingsMenu settings={graphics} onChange={setGraphics} />

      <aside className="panel">
        <header className="panel__header">
          <h1>
            Planet<span>3D</span>
          </h1>
          <p>{tab === 'circuit' ? 'Construis ton circuit autour du monde.' : 'Suis un avion en temps réel.'}</p>
        </header>

        <div className="tabs" role="group" aria-label="Fonction du panneau">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              className={tab === t.id ? 'is-active' : undefined}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'circuit' ? (
          <>
            <CityAutocomplete onSelect={add} lastPlaceId={stops.at(-1)?.place.id} />

            <div className="panel__body">
              <StopList stops={stops} onRemove={remove} onMove={move} onFocus={(s) => focusOn(s.place)} />
            </div>

            {stops.length > 0 && (
              <footer className="panel__footer">
                <div>
                  <strong>{stops.length}</strong> étape{stops.length > 1 ? 's' : ''}
                  {stops.length > 1 && (
                    <>
                      {' · '}
                      <strong>{formatKm(totalKm)}</strong>
                    </>
                  )}
                </div>
                <button type="button" className="link-button" onClick={clear}>
                  Tout effacer
                </button>
              </footer>
            )}
          </>
        ) : (
          <FlightPanel
            tracking={tracking}
            onFocus={(at) => focusOn(at, PLANE_VIEW_DISTANCE)}
            air={air}
            showTraffic={showTraffic}
            onShowTraffic={setShowTraffic}
          />
        )}
      </aside>
    </div>
  )
}
