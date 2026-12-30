import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { BorderStyle, GraphicsSettings, Quality } from '../../hooks/useGraphicsSettings'
import { FRAME_RATES } from '../../lib/frameRate'
import { getTargetRate, subscribeTargetRate } from '../../lib/frameStats'
import { FpsMeter } from './FpsMeter'

const QUALITY_OPTIONS: { value: Quality; label: string }[] = [
  { value: 'low', label: 'Léger' },
  { value: 'medium', label: 'Équilibré' },
  { value: 'high', label: 'Réaliste' },
]

const BORDER_OPTIONS: { value: BorderStyle; label: string }[] = [
  { value: 'beads', label: 'Perles' },
  { value: 'grid', label: 'Grille' },
  { value: 'dense', label: 'Dense' },
]

const RATE_OPTIONS: { value: GraphicsSettings['frameRate']; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  ...FRAME_RATES.map((value) => ({ value, label: String(value) })),
]

function Picker<T extends string | number>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
  label: string
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'is-active' : undefined}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

interface Props {
  settings: GraphicsSettings
  onChange: (patch: Partial<GraphicsSettings>) => void
}

/** Menu des fonctionnalités graphiques (en haut à droite), avec le compteur FPS. */
export function SettingsMenu({ settings, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const targetRate = useSyncExternalStore(subscribeTargetRate, getTargetRate)

  // Fermeture au clic à l'extérieur et avec Échap.
  useEffect(() => {
    if (!open) return
    const onPointer = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="settings" ref={rootRef}>
      <div className="settings__bar">
        <FpsMeter />
        <button
          type="button"
          className={`settings__toggle${open ? ' is-open' : ''}`}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label="Réglages graphiques"
          onClick={() => setOpen((o) => !o)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              d="M4 7h10M18 7h2M4 17h4M12 17h8"
            />
            <circle cx="16" cy="7" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <circle cx="10" cy="17" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
          </svg>
        </button>
      </div>

      {open && (
        <div className="settings__panel" id={panelId} role="dialog" aria-label="Réglages graphiques">
          <section className="settings__section">
            <div className="settings__row">
              <span className="settings__label">Nuages</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.cloudsEnabled}
                className={`switch${settings.cloudsEnabled ? ' is-on' : ''}`}
                onClick={() => onChange({ cloudsEnabled: !settings.cloudsEnabled })}
              >
                <span className="switch__thumb" />
                <span className="visually-hidden">{settings.cloudsEnabled ? 'Désactiver' : 'Activer'} les nuages</span>
              </button>
            </div>
            {settings.cloudsEnabled && (
              <Picker
                options={QUALITY_OPTIONS}
                label="Détail des nuages"
                value={settings.clouds}
                onChange={(clouds) => onChange({ clouds })}
              />
            )}
          </section>

          <section className="settings__section">
            <div className="settings__row">
              <span className="settings__label">Mer</span>
            </div>
            <Picker
              options={QUALITY_OPTIONS}
              label="Détail de la mer"
              value={settings.ocean}
              onChange={(ocean) => onChange({ ocean })}
            />
          </section>

          <section className="settings__section">
            <div className="settings__row">
              <span className="settings__label">Frontières</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.bordersEnabled}
                className={`switch${settings.bordersEnabled ? ' is-on' : ''}`}
                onClick={() => onChange({ bordersEnabled: !settings.bordersEnabled })}
              >
                <span className="switch__thumb" />
                <span className="visually-hidden">{settings.bordersEnabled ? 'Masquer' : 'Afficher'} les frontières</span>
              </button>
            </div>
            {settings.bordersEnabled && (
              <Picker
                options={BORDER_OPTIONS}
                label="Style des frontières"
                value={settings.borders}
                onChange={(borders) => onChange({ borders })}
              />
            )}
          </section>

          <section className="settings__section">
            <div className="settings__row">
              <span className="settings__label">Fluidité</span>
              {settings.frameRate === 'auto' && <span className="settings__value">{targetRate} images/s</span>}
            </div>
            <Picker
              options={RATE_OPTIONS}
              label="Images par seconde"
              value={settings.frameRate}
              onChange={(frameRate) => onChange({ frameRate })}
            />
          </section>

          <p className="settings__hint">« Réaliste » et 120 images par seconde sollicitent davantage le processeur graphique et la batterie.</p>
        </div>
      )}
    </div>
  )
}
