import type { LatLng } from '../lib/geo'

export interface Airport extends LatLng {
  /** Code à trois lettres (ex. CDG). */
  code: string
  name: string
  city: string
}

export interface FlightRoute {
  origin: Airport
  destination: Airport
}

/** Un vol tel qu'il peut apparaître sur les récepteurs. */
export interface FlightIdentity {
  /** Indicatif radio diffusé par l'avion (ex. BAW117). */
  callsign: string
  airline?: string
}

/** Position reçue d'un avion. */
export interface FlightFix extends LatLng {
  /** Instant de la mesure (ms, horloge locale). */
  seenAt: number
  /** Cap suivi au sol, en degrés depuis le nord. */
  track: number
  speedKmh: number
  altitudeM: number
  /** Vitesse verticale (m/min), positive en montée. */
  climb: number
  onGround: boolean
  aircraft?: string
  registration?: string
}

/** Erreur dont le message peut être montré tel quel à l'utilisateur. */
export class FlightError extends Error {}

/**
 * Contrat d'une source de vols. Pour en changer (FlightAware, OpenSky…),
 * implémenter cette interface puis l'exporter dans `index.ts`.
 */
export interface FlightProvider {
  /** Crédits à afficher avec les données. */
  attribution: { label: string; url: string }[]
  /** Indicatifs possibles pour un numéro saisi, du plus au moins probable. */
  identify(input: string, signal?: AbortSignal): Promise<FlightIdentity[]>
  /** Dernière position connue, ou null si l'avion n'est pas capté. */
  position(callsign: string, signal?: AbortSignal): Promise<FlightFix | null>
  /** Trajet habituel, ou null s'il est inconnu. Peut être faux : à recouper. */
  route(callsign: string, signal?: AbortSignal): Promise<FlightRoute | null>
}

export interface TrafficPlane extends FlightFix {
  callsign: string
  /** Où l'avion était affiché avant ce relevé : il glisse de là à sa position mesurée. */
  from?: LatLng
}

/** Tous les avions en vol à un instant donné. */
export interface AirTraffic {
  planes: TrafficPlane[]
  receivedAt: number
  /** Délai conseillé avant le prochain relevé, selon le quota restant. */
  refreshMs: number
}

/** Contrat d'une source du trafic mondial (export dans `index.ts`). */
export interface TrafficProvider {
  attribution: { label: string; url: string }
  snapshot(signal?: AbortSignal): Promise<AirTraffic>
}
