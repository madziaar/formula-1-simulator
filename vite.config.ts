import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  plugins: [
    cloudflare(
      command === 'serve'
        ? {
            auxiliaryWorkers: [
              { configPath: './freebuff-realtime/wrangler.jsonc' },
            ],
          }
        : {},
    ),
  ],
  server: {
    host: '127.0.0.1',
    port: 5191,
    strictPort: false,
    allowedHosts: true,
  },
  build: {
    chunkSizeWarningLimit: 900,
  },
}))
