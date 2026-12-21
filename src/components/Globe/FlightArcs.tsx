import type { Stop } from '../../hooks/useItinerary'
import { FlightArc } from './FlightArc'

/** Un arc par paire d'étapes consécutives. */
export function FlightArcs({ stops }: { stops: Stop[] }) {
  const legs = []
  for (let i = 1; i < stops.length; i++) {
    const from = stops[i - 1]
    const to = stops[i]
    if (from.place.id === to.place.id) continue
    // La clé dépend des deux étapes : un vol existant n'est pas ré-animé.
    legs.push(<FlightArc key={`${from.key}>${to.key}`} from={from.place} to={to.place} />)
  }
  return <group>{legs}</group>
}
