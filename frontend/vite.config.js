import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { chunkGroups } from './chunkGroups.js'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // Vite 8 bundles with Rolldown: output.codeSplitting.groups is the
    // supported form of Rollup's manualChunks (deprecated there). The
    // vendor chunks (react, router, axios) and one chunk per role's pages:
    // see chunkGroups.js. Pages are loaded with React.lazy (src/routes/pages.js).
    rolldownOptions: {
      output: {
        codeSplitting: { groups: chunkGroups },
      },
    },
  },
})
