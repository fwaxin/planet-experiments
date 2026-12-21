import { useEffect, useRef } from 'react'

/**
 * Compteur d'images par seconde : moyenne sur une demi-seconde, plus la pire
 * image de la période (en ms) pour repérer les à-coups. Mis à jour directement
 * dans le DOM, sans rendu React à chaque image.
 */
export function FpsMeter() {
  const fpsRef = useRef<HTMLSpanElement>(null)
  const msRef = useRef<HTMLSpanElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let raf = 0
    let frames = 0
    let worst = 0
    let last = performance.now()
    let windowStart = last
    const tick = (now: number) => {
      const dt = now - last
      last = now
      frames++
      worst = Math.max(worst, dt)
      if (now - windowStart >= 500) {
        const fps = Math.round((frames * 1000) / (now - windowStart))
        if (fpsRef.current) fpsRef.current.textContent = String(fps)
        if (msRef.current) msRef.current.textContent = `${worst.toFixed(1)} ms max`
        rootRef.current?.setAttribute('data-level', fps >= 55 ? 'good' : fps >= 30 ? 'ok' : 'bad')
        frames = 0
        worst = 0
        windowStart = now
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div className="fps" ref={rootRef} data-level="good" title="Images par seconde (et pire image de la dernière demi-seconde)">
      <span className="fps__value" ref={fpsRef}>
        –
      </span>
      <span className="fps__unit">FPS</span>
      <span className="fps__ms" ref={msRef} />
    </div>
  )
}
