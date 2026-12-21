import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // three.js + R3F pèsent ~1,2 Mo minifiés (≈350 Ko gzip) : attendu pour une scène 3D.
    chunkSizeWarningLimit: 1500,
  },
})
