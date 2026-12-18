import { env } from 'node:process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: env.API_PROXY_TARGET || 'http://127.0.0.1:4100',
        changeOrigin: true,
      },
      '/socket.io': {
        target: env.API_PROXY_TARGET || 'http://127.0.0.1:4100',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    exclude: ['node_modules/**', 'dist/**', 'tests/e2e/**'],
  },
})
