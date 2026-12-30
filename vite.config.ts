import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv, type Connect, type Plugin, type ProxyOptions } from 'vite'

/** Relais vers un service de vols qui n'autorise pas les appels directs depuis un navigateur. */
const relay = (prefix: string, target: string, path: string, token?: () => string | null): ProxyOptions => ({
  target,
  changeOrigin: true,
  rewrite: (url) => url.replace(prefix, path),
  // Le service n'a pas à recevoir les cookies ni l'adresse de la page locale.
  configure: (proxy) =>
    proxy.on('proxyReq', (req) => {
      req.removeHeader('cookie')
      req.removeHeader('referer')
      const bearer = token?.()
      if (bearer) req.setHeader('authorization', `Bearer ${bearer}`)
    }),
})

const OPENSKY_AUTH = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token'

/**
 * Compte OpenSky facultatif (.env.local) : dix fois plus de relevés par jour. Le jeton
 * est obtenu et gardé ici ; en cas d'échec, on continue sans compte.
 */
function openskyAuth(id?: string, secret?: string) {
  let token: string | null = null
  let renewAt = 0
  let pending: Promise<void> | null = null
  const renew = async () => {
    try {
      const res = await fetch(OPENSKY_AUTH, {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id!, client_secret: secret! }),
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as { access_token: string; expires_in: number }
      token = data.access_token
      renewAt = Date.now() + (data.expires_in - 60) * 1000
    } catch (err) {
      token = null
      renewAt = Date.now() + 5 * 60_000
      console.warn('Connexion à OpenSky impossible, suite sans compte :', err instanceof Error ? err.message : err)
    }
  }
  const middleware: Connect.NextHandleFunction = (_req, _res, next) => {
    if (!id || !secret || Date.now() < renewAt) return next()
    pending ??= renew().finally(() => (pending = null))
    void pending.then(() => next())
  }
  const plugin: Plugin = {
    name: 'opensky-auth',
    configureServer: (server) => void server.middlewares.use('/api/opensky', middleware),
    configurePreviewServer: (server) => void server.middlewares.use('/api/opensky', middleware),
  }
  return { plugin, token: () => token }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, 'OPENSKY_')
  const opensky = openskyAuth(env.OPENSKY_CLIENT_ID, env.OPENSKY_CLIENT_SECRET)
  const proxy = {
    '/api/adsb': relay('/api/adsb', 'https://api.adsb.lol', '/v2'),
    '/api/opensky': relay('/api/opensky', 'https://opensky-network.org', '/api', opensky.token),
  }
  return {
    plugins: [react(), opensky.plugin],
    server: { proxy },
    preview: { proxy },
    build: {
      // three.js + R3F pèsent ~1,2 Mo minifiés (≈350 Ko gzip) : attendu pour une scène 3D.
      chunkSizeWarningLimit: 1500,
    },
  }
})
