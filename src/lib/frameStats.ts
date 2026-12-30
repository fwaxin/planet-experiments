import type { FrameRate } from './frameRate'

/**
 * Images réellement rendues. L'écran se rafraîchit souvent plus vite que la scène :
 * un compteur basé sur requestAnimationFrame afficherait la cadence de l'écran.
 */
type FrameListener = (now: number) => void
const frameListeners = new Set<FrameListener>()

export function onFrame(listener: FrameListener): () => void {
  frameListeners.add(listener)
  return () => frameListeners.delete(listener)
}

export const reportFrame = (now: number) => frameListeners.forEach((listener) => listener(now))

/** Cadence visée en ce moment (celle qu'a retenue le mode automatique, le cas échéant). */
let target: FrameRate = 60
const targetListeners = new Set<() => void>()

export const getTargetRate = () => target

export function setTargetRate(rate: FrameRate) {
  if (rate === target) return
  target = rate
  targetListeners.forEach((listener) => listener())
}

export function subscribeTargetRate(listener: () => void): () => void {
  targetListeners.add(listener)
  return () => targetListeners.delete(listener)
}
