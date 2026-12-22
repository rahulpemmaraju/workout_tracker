import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// BASE_PATH is set by the GitHub Pages workflow (e.g. "/workout-tracker/").
const base = process.env.BASE_PATH ?? '/'

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Workout Tracker',
        short_name: 'Workouts',
        description: 'Program tracker backed by Google Sheets',
        theme_color: '#fcf9ec',
        background_color: '#fcf9ec',
        display: 'standalone',
        start_url: base,
        scope: base,
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
      workbox: {
        // Default is js/css/html; the Fredoka font and icon need to work offline too.
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        // Never cache Google API calls; the app handles offline itself.
        navigateFallbackDenylist: [/^\/__/],
        runtimeCaching: [],
      },
    }),
  ],
  test: {
    environment: 'node',
  },
})
