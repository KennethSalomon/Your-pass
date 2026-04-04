import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  base: '/',
  root: './',
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        checkout: resolve(__dirname, 'checkout.html'),
        paiement: resolve(__dirname, 'paiement.html'),
        connexion: resolve(__dirname, 'connexion.html'),
        events: resolve(__dirname, 'events.html'),
        eventDetail: resolve(__dirname, 'event-detail.html'),
        scanner: resolve(__dirname, 'scanner.html'),
        success: resolve(__dirname, 'success.html'),
        contact: resolve(__dirname, 'contact.html'),
        ads: resolve(__dirname, 'ads.html'),
      }
    }
  },
  server: {
    port: 3000,
    open: true
  }
});
