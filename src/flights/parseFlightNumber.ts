export interface ParsedFlight {
  /** Code compagnie : deux caractères (IATA, billet) ou trois lettres (ICAO, radio). */
  airline: string
  kind: 'iata' | 'icao'
  /** Suffixes à essayer après le code ICAO (« 6 » peut être diffusé « 006 »). */
  suffixes: string[]
}

/** Analyse « AF 006 », « BA117 », « VIR103M »… Renvoie null si ce n'est pas un numéro de vol. */
export function parseFlightNumber(input: string): ParsedFlight | null {
  const text = input.toUpperCase().replace(/[\s-]/g, '')
  const icao = /^([A-Z]{3})(\d[A-Z0-9]{0,4})$/.exec(text)
  const iata = /^([A-Z][A-Z0-9]|\d[A-Z])(\d{1,4}[A-Z]?)$/.exec(text)
  const match = icao ?? iata
  if (!match) return null
  const [, airline, raw] = match
  const short = raw.replace(/^0+(?=\d)/, '')
  const padded = /^\d{1,2}$/.test(short) ? short.padStart(3, '0') : short
  return { airline, kind: icao ? 'icao' : 'iata', suffixes: [...new Set([short, raw, padded])] }
}
