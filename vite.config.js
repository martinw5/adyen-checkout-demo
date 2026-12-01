import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  server: {
    host: 'localhost',
    port: 8080,
    strictPort: true,

    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
      }
    }
  },
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
})
