import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import fs from 'node:fs'

// Estas cabeceras permiten que el OCR use varios hilos (más rápido).
const cabeceras = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

// js-clipper (dependencia del OCR) viene en Latin-1 y el empaquetador exige UTF-8.
const latin1: Plugin = {
  name: 'latin1-js-clipper',
  enforce: 'pre',
  load(id) {
    if (id.includes('js-clipper') && id.endsWith('.js')) return fs.readFileSync(id.split('?')[0], 'latin1')
  },
}

export default defineConfig({
  base: './',
  plugins: [latin1, react()],
  // versión de ONNX Runtime solo-WebAssembly (sin WebGPU): más liviana y estable
  resolve: { alias: [{ find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/wasm' }] },
  server: { headers: cabeceras },
  preview: { headers: cabeceras },
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
    rolldownOptions: { plugins: [latin1 as never] },
  },
  build: { chunkSizeWarningLimit: 12000 },
})
