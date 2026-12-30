/** Temps de calcul par tranche (ms) : laisse l'animation tourner entre deux. */
const SLICE_MS = 7

/** Déroule un long calcul par petites tranches. Renvoie de quoi l'interrompre. */
export function runSliced<T>(work: Generator<void, T>, onDone: (result: T) => void): () => void {
  let timer = 0
  const slice = () => {
    const start = performance.now()
    do {
      const step = work.next()
      if (step.done) return onDone(step.value)
    } while (performance.now() - start < SLICE_MS)
    timer = window.setTimeout(slice)
  }
  timer = window.setTimeout(slice)
  return () => window.clearTimeout(timer)
}
