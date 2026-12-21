import { useId, useRef, useState, type KeyboardEvent } from 'react'
import type { Place } from '../../geo'
import { MIN_QUERY_LENGTH, usePlaceSearch } from '../../hooks/usePlaceSearch'
import { describePlace, formatPopulation } from '../../lib/format'

interface Props {
  onSelect: (place: Place) => void
  /** Dernière étape du circuit : on ne peut pas l'ajouter deux fois de suite. */
  lastPlaceId?: string
}

export function CityAutocomplete({ onSelect, lastPlaceId }: Props) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = useId()
  const { status, results } = usePlaceSearch(query)

  const showList = open && query.trim().length >= MIN_QUERY_LENGTH
  const activeIndex = results.length ? Math.min(active, results.length - 1) : -1

  const select = (place: Place) => {
    if (place.id === lastPlaceId) return
    onSelect(place)
    setQuery('')
    setActive(0)
    inputRef.current?.focus()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && results.length) {
      e.preventDefault()
      setOpen(true)
      setActive((activeIndex + 1) % results.length)
    } else if (e.key === 'ArrowUp' && results.length) {
      e.preventDefault()
      setActive((activeIndex - 1 + results.length) % results.length)
    } else if (e.key === 'Enter' && activeIndex >= 0 && showList) {
      e.preventDefault()
      select(results[activeIndex])
    } else if (e.key === 'Escape') {
      if (showList) setOpen(false)
      else setQuery('')
    }
  }

  return (
    <div className="autocomplete">
      <label className="autocomplete__label" htmlFor={`${listId}-input`}>
        Ajouter une étape
      </label>
      <div className="autocomplete__field">
        <svg className="autocomplete__icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="m20 20-4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          id={`${listId}-input`}
          type="text"
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Paris, Tokyo, Lima…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {status === 'loading' && <span className="autocomplete__spinner" aria-label="Recherche en cours" />}
      </div>

      {showList && (
        <ul className="autocomplete__list" id={listId} role="listbox">
          {status === 'error' && <li className="autocomplete__message">Service de recherche indisponible.</li>}
          {status === 'success' && results.length === 0 && (
            <li className="autocomplete__message">Aucune ville trouvée.</li>
          )}
          {status === 'loading' && results.length === 0 && <li className="autocomplete__message">Recherche…</li>}
          {results.map((place, i) => {
            const disabled = place.id === lastPlaceId
            return (
              <li
                key={place.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                aria-disabled={disabled}
                className={`autocomplete__option${i === activeIndex ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => select(place)}
              >
                <span className="autocomplete__name">{place.name}</span>
                <span className="autocomplete__meta">
                  {disabled ? 'Déjà votre dernière étape' : describePlace(place)}
                </span>
                {place.population ? (
                  <span className="autocomplete__pop">{formatPopulation(place.population)}</span>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
