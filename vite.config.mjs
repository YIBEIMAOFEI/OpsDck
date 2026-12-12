import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/@xterm/')) return 'terminal'
          if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'react'
        },
      },
    },
  },
})
