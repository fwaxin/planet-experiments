import { useEffect, useId, useState, type FormEvent } from 'react'
import { flightProvider, trafficProvider, type AirTraffic } from '../../flights'
import type { AirTrafficState } from '../../hooks/useAirTraffic'
import type { FlightTracking, TrackedFlight } from '../../hooks/useFlightTracking'
import { estimatePosition } from '../../lib/flight'
import { formatAge, formatDuration, formatKm, formatNumber } from '../../lib/format'
import { haversineKm, type LatLng } from '../../lib/geo'

interface Props {
  tracking: FlightTracking
  onFocus: (at: LatLng) => void
  air: AirTrafficState
  showTraffic: boolean
  onShowTraffic: (show: boolean) => void
}

function phaseOf({ fix }: TrackedFlight) {
  if (fix.onGround) return 'Au sol'
  if (fix.climb > 90) return 'En montée'
  if (fix.climb < -90) return 'En descente'
  return 'En croisière'
}

/** Heure courante, actualisée chaque seconde. */
function useNow() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function TrafficStatus({ traffic }: { traffic: AirTraffic }) {
  const now = useNow()
  return `${formatNumber(traffic.planes.length)} avions · relevé ${formatAge(now - traffic.receivedAt)}`
}

function FlightDetails({ flight, onFocus }: { flight: TrackedFlight; onFocus: Props['onFocus'] }) {
  const now = useNow()
  const { fix, route } = flight
  const at = estimatePosition(fix, route, now)
  const done = route ? haversineKm(route.origin, at) : 0
  const left = route ? haversineKm(at, route.destination) : 0
  const badge = at.arrived ? 'Sans doute arrivé' : at.estimated ? 'Position estimée' : 'En direct'

  return (
    <div className="flight">
      <div className="flight__head">
        <div>
          <strong className="flight__callsign">{flight.callsign}</strong>
          <span className="flight__meta">
            {[flight.airline, fix.aircraft, fix.registration].filter(Boolean).join(' · ')}
          </span>
        </div>
        <span className={`flight__badge${at.estimated ? ' is-estimated' : ''}`}>{badge}</span>
      </div>

      {route ? (
        <div className="flight__route">
          <div className="flight__airports">
            <span title={route.origin.name}>
              <strong>{route.origin.code}</strong> {route.origin.city}
            </span>
            <span title={route.destination.name}>
              <strong>{route.destination.code}</strong> {route.destination.city}
            </span>
          </div>
          <div className="flight__bar">
            <span style={{ width: `${(100 * done) / Math.max(done + left, 1)}%` }} />
          </div>
          <div className="flight__meta">
            {formatKm(left)} restants
            {!fix.onGround && fix.speedKmh > 100 && left > 0 && ` · environ ${formatDuration(left / fix.speedKmh)}`}
          </div>
        </div>
      ) : (
        <p className="flight__note">Trajet inconnu : seule la position de l’avion est affichée.</p>
      )}

      <dl className="flight__stats">
        <div>
          <dt>Altitude</dt>
          <dd>{formatNumber(fix.altitudeM)} m</dd>
        </div>
        <div>
          <dt>Vitesse</dt>
          <dd>{formatNumber(fix.speedKmh)} km/h</dd>
        </div>
        <div>
          <dt>Phase</dt>
          <dd>{phaseOf(flight)}</dd>
        </div>
        <div>
          <dt>Dernier signal</dt>
          <dd>{formatAge(now - fix.seenAt)}</dd>
        </div>
      </dl>

      {at.estimated && (
        <p className="flight__note">
          Aucune antenne ne capte l’avion (fréquent au-dessus des océans). Sa position est calculée d’après son dernier
          cap et sa dernière vitesse.
        </p>
      )}

      <button type="button" className="flight__button" onClick={() => onFocus({ lat: at.lat, lng: at.lng })}>
        Centrer sur l’avion
      </button>
    </div>
  )
}

/** Onglet « Vol en direct » : recherche par numéro de vol et état de l'avion. */
export function FlightPanel({ tracking, onFocus, air, showTraffic, onShowTraffic }: Props) {
  const { status, flight, error, track, stop } = tracking
  const [query, setQuery] = useState('')
  const inputId = useId()
  const trafficId = useId()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (query.trim()) track(query)
  }

  return (
    <>
      <form className="autocomplete" onSubmit={submit}>
        <label className="autocomplete__label" htmlFor={inputId}>
          Numéro de vol
        </label>
        <div className="flight__search">
          <input
            id={inputId}
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={10}
            placeholder="BA117, AF 006…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" className="flight__button" disabled={!query.trim() || status === 'searching'}>
            {status === 'searching' ? 'Recherche…' : 'Suivre'}
          </button>
        </div>
      </form>

      <div className="traffic">
        <div className="traffic__row">
          <span id={trafficId}>Tous les avions en vol</span>
          <button
            type="button"
            role="switch"
            aria-checked={showTraffic}
            aria-labelledby={trafficId}
            className={`switch${showTraffic ? ' is-on' : ''}`}
            onClick={() => onShowTraffic(!showTraffic)}
          >
            <span className="switch__thumb" />
          </button>
        </div>
        {showTraffic && (
          <span className="flight__meta">
            {air.error ?? (air.traffic ? <TrafficStatus traffic={air.traffic} /> : 'Chargement…')}
          </span>
        )}
      </div>

      <div className="panel__body">
        {error && (
          <p className="flight__error" role="alert">
            {error}
          </p>
        )}
        {flight ? (
          <FlightDetails key={flight.callsign} flight={flight} onFocus={onFocus} />
        ) : (
          !error && (
            <p className="stops__empty">
              Saisis le numéro indiqué sur le billet, ou clique sur un avion du globe pour le suivre.
            </p>
          )
        )}
      </div>

      <footer className="panel__footer">
        <span className="flight__credits">
          Données :{' '}
          {[...flightProvider.attribution, ...(showTraffic ? [trafficProvider.attribution] : [])].map((a, i) => (
            <span key={a.url}>
              {i > 0 && ', '}
              <a href={a.url} target="_blank" rel="noreferrer">
                {a.label}
              </a>
            </span>
          ))}
        </span>
        {flight && (
          <button type="button" className="link-button" onClick={stop}>
            Arrêter
          </button>
        )}
      </footer>
    </>
  )
}
