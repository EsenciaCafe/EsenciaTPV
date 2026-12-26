import {defineConfig} from 'vite';

// Separate static build for esenciacafe.es. No staff session, analytics or POS scripts.
export default defineConfig({
  root:'gift-client',base:'./',publicDir:false,
  build:{outDir:'../output/gift-web',emptyOutDir:true,sourcemap:false,chunkSizeWarningLimit:1100}
});
