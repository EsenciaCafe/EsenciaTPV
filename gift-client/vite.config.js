import {defineConfig} from 'vite';
import {giftImages} from '../scripts/gift-images.js';

// Separate static build for esenciacafe.es. No staff session, analytics or POS scripts.
export default defineConfig({
  root:'gift-client',base:'./',publicDir:false,
  plugins:[giftImages()],
  build:{outDir:'../output/gift-web',emptyOutDir:true,sourcemap:false,chunkSizeWarningLimit:1100}
});
