import { createAdsbProvider } from './adsbProvider'
import { createOpenSkyProvider } from './openskyProvider'

export * from './types'

/** Source de vols utilisée par l'application : changer ici pour une autre. */
export const flightProvider = createAdsbProvider()

/** Source du trafic mondial. */
export const trafficProvider = createOpenSkyProvider()
