import { useThree } from '@react-three/fiber'
import { useEffect, useRef } from 'react'
import type { GraphicsSettings } from '../../hooks/useGraphicsSettings'
import { AutoFrameRate } from '../../lib/frameRate'
import { reportFrame, setTargetRate } from '../../lib/frameStats'

/** Avance tolérée sur l'échéance : les rafraîchissements ne tombent jamais au moment exact. */
const TOLERANCE_MS = 2
/** Après une pause (onglet masqué), l'animation reprend au lieu de faire un bond. */
const MAX_STEP_MS = 250

interface BatteryManager extends EventTarget {
  charging: boolean
  level: number
}

/**
 * Boucle de rendu à cadence limitée (le Canvas est en `frameloop="never"`) : les
 * rafraîchissements de l'écran en trop ne coûtent ni calcul ni énergie.
 */
export function FrameLoop({ graphics }: { graphics: GraphicsSettings }) {
  const advance = useThree((s) => s.advance)
  const size = useThree((s) => s.size)
  const { frameRate } = graphics
  const auto = useRef<AutoFrameRate | null>(null)
  /** Temps de l'animation (ms) : conservé quand la cadence change. */
  const elapsed = useRef(0)

  // Une scène plus lourde ou plus légère remet en cause le choix automatique.
  useEffect(() => auto.current?.reset(performance.now()), [graphics, size.width, size.height])

  useEffect(() => {
    const controller = frameRate === 'auto' ? new AutoFrameRate(performance.now()) : null
    auto.current = controller

    let raf = 0
    let lastTick = performance.now()
    let lastFrame = lastTick
    let due = lastTick
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const rate = controller ? controller.rate : (frameRate as Exclude<typeof frameRate, 'auto'>)
      setTargetRate(rate)
      const tick = now - lastTick
      lastTick = now
      if (now < due - TOLERANCE_MS) {
        controller?.sample(now, tick, null)
        return
      }
      const interval = 1000 / rate
      // Échéances régulières ; en cas de retard, on repart d'ici sans rattraper.
      due = Math.max(due + interval, now + interval / 2)
      const step = now - lastFrame
      lastFrame = now
      controller?.sample(now, tick, step)
      elapsed.current += Math.min(step, MAX_STEP_MS)
      advance(elapsed.current / 1000)
      reportFrame(now)
    }
    raf = requestAnimationFrame(loop)

    const onVisibility = () => controller?.pause(performance.now())
    document.addEventListener('visibilitychange', onVisibility)

    let battery: BatteryManager | null = null
    let alive = true
    const onPower = () => {
      if (battery) controller?.setPower({ charging: battery.charging, level: battery.level }, performance.now())
    }
    if (controller) {
      const { getBattery } = navigator as Navigator & { getBattery?: () => Promise<BatteryManager> }
      getBattery?.call(navigator).then(
        (b) => {
          if (!alive) return
          battery = b
          b.addEventListener('chargingchange', onPower)
          b.addEventListener('levelchange', onPower)
          onPower()
        },
        () => {}, // Refusé par le navigateur : alimentation inconnue, plafond à 60.
      )
    }

    return () => {
      alive = false
      auto.current = null
      cancelAnimationFrame(raf)
      document.removeEventListener('visibilitychange', onVisibility)
      battery?.removeEventListener('chargingchange', onPower)
      battery?.removeEventListener('levelchange', onPower)
    }
  }, [advance, frameRate])

  return null
}
