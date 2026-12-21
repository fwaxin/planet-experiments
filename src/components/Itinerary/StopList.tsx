import type { Stop } from '../../hooks/useItinerary'
import { describePlace, formatKm } from '../../lib/format'
import { haversineKm } from '../../lib/geo'

interface Props {
  stops: Stop[]
  onRemove: (key: string) => void
  onMove: (key: string, delta: -1 | 1) => void
  onFocus: (stop: Stop) => void
}

export function StopList({ stops, onRemove, onMove, onFocus }: Props) {
  if (stops.length === 0) {
    return (
      <p className="stops__empty">
        Cherche une ville et ajoute-la au circuit. Ajoute au moins deux étapes pour voir les vols.
      </p>
    )
  }

  return (
    <ol className="stops">
      {stops.map((stop, i) => {
        const prev = stops[i - 1]
        const leg = prev ? haversineKm(prev.place, stop.place) : 0
        return (
          <li key={stop.key} className="stop">
            {prev && <div className="stop__leg">✈ {formatKm(leg)}</div>}
            <div className="stop__row">
              <span className={`stop__badge${i === 0 ? ' is-start' : ''}`}>{i + 1}</span>
              <button type="button" className="stop__place" onClick={() => onFocus(stop)} title="Centrer sur le globe">
                <span className="stop__name">{stop.place.name}</span>
                <span className="stop__meta">{describePlace(stop.place)}</span>
              </button>
              <div className="stop__actions">
                <button type="button" aria-label="Monter" disabled={i === 0} onClick={() => onMove(stop.key, -1)}>
                  ↑
                </button>
                <button
                  type="button"
                  aria-label="Descendre"
                  disabled={i === stops.length - 1}
                  onClick={() => onMove(stop.key, 1)}
                >
                  ↓
                </button>
                <button type="button" aria-label="Retirer" className="is-danger" onClick={() => onRemove(stop.key)}>
                  ✕
                </button>
              </div>
            </div>
          </li>
        )
      })}
    </ol>
  )
}
