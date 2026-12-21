import { useCallback, useMemo, useReducer } from 'react'
import type { Place } from '../geo'

export interface Stop {
  /** Identifiant unique de l'étape (une même ville peut revenir plusieurs fois). */
  key: string
  place: Place
}

type Action =
  | { type: 'add'; stop: Stop }
  | { type: 'remove'; key: string }
  | { type: 'move'; key: string; delta: -1 | 1 }
  | { type: 'clear' }

function reducer(state: Stop[], action: Action): Stop[] {
  switch (action.type) {
    case 'add': {
      const last = state.at(-1)
      if (last?.place.id === action.stop.place.id) return state
      return [...state, action.stop]
    }
    case 'remove':
      return state.filter((s) => s.key !== action.key)
    case 'move': {
      const i = state.findIndex((s) => s.key === action.key)
      const j = i + action.delta
      if (i < 0 || j < 0 || j >= state.length) return state
      const next = state.slice()
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    }
    case 'clear':
      return []
  }
}

export function useItinerary() {
  const [stops, dispatch] = useReducer(reducer, [])

  const add = useCallback(
    (place: Place) => dispatch({ type: 'add', stop: { key: crypto.randomUUID(), place } }),
    [],
  )
  const remove = useCallback((key: string) => dispatch({ type: 'remove', key }), [])
  const move = useCallback((key: string, delta: -1 | 1) => dispatch({ type: 'move', key, delta }), [])
  const clear = useCallback(() => dispatch({ type: 'clear' }), [])

  return useMemo(() => ({ stops, add, remove, move, clear }), [stops, add, remove, move, clear])
}
