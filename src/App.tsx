import { useMemo, useState } from 'react'
import type { FocusRequest } from './components/Globe/CameraRig'
import { Globe } from './components/Globe/Globe'
import { CityAutocomplete } from './components/Itinerary/CityAutocomplete'
import { StopList } from './components/Itinerary/StopList'
import { SettingsMenu } from './components/Settings/SettingsMenu'
import type { Place } from './geo'
import { useItinerary } from './hooks/useItinerary'
import { useGlobeLayout } from './hooks/useGlobeLayout'
import { useGraphicsSettings } from './hooks/useGraphicsSettings'
import { useUserLocation } from './hooks/useUserLocation'
import { formatKm } from './lib/format'
import { haversineKm } from './lib/geo'
import './App.css'

export default function App() {
  const { stops, add, remove, move, clear } = useItinerary()
  const [focus, setFocus] = useState<FocusRequest | null>(null)
  const layout = useGlobeLayout()
  const home = useUserLocation()
  const [graphics, setGraphics] = useGraphicsSettings()

  const focusOn = (place: Place) => setFocus({ lat: place.lat, lng: place.lng, nonce: Date.now() })

  const totalKm = useMemo(
    () => stops.reduce((sum, s, i) => (i ? sum + haversineKm(stops[i - 1].place, s.place) : 0), 0),
    [stops],
  )

  return (
    <div className="app">
      <div className="globe-layer">
        <Globe stops={stops} focus={focus} layout={layout} home={home} graphics={graphics} />
      </div>

      <SettingsMenu settings={graphics} onChange={setGraphics} />

      <aside className="panel">
        <header className="panel__header">
          <h1>
            Planet<span>3D</span>
          </h1>
          <p>Construis ton circuit autour du monde.</p>
        </header>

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
      </aside>
    </div>
  )
}
