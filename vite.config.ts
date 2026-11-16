import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import pkg from './package.json' with { type: 'json' };

// GitHub Pages serves the app from /<repo>/; CI sets VITE_BASE (GDD 3.1, 19).
const base = process.env.VITE_BASE || '/';

export default defineConfig({
  base,
  plugins: [
    react(),
    // Installable, offline after one visit (GDD 19). Paths are relative so the app works
    // under any base path. Supabase uploads are POSTs, which the service worker leaves alone.
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      manifest: {
        name: 'laundry days',
        short_name: 'laundry days',
        description: 'Sort the laundry, size the loads, beat the clock.',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#002B36',
        theme_color: '#073642',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,webmanifest}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  // The game version shown in settings and stamped on recorded runs (GDD 15, 17).
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  test: {
    include: ['src/tests/**/*.test.ts'],
    environment: 'node',
  },
});
