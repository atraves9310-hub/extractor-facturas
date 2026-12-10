// Copia los modelos de PaddleOCR, los archivos WebAssembly de ONNX Runtime y el worker de PDF.js
// a public/ para que el navegador los cargue desde el propio sitio.
// Se ejecuta solo antes de `npm run dev` y `npm run build`.
import fs from 'node:fs';
import path from 'node:path';

const raiz = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const copias = [
  ['node_modules/@gutenye/ocr-models/assets/ch_PP-OCRv4_det_infer.onnx', 'public/models/det.onnx'],
  ['node_modules/@gutenye/ocr-models/assets/ch_PP-OCRv4_rec_infer.onnx', 'public/models/rec.onnx'],
  ['node_modules/@gutenye/ocr-models/assets/ppocr_keys_v1.txt', 'public/models/keys.txt'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'public/ort/ort-wasm-simd-threaded.wasm'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', 'public/ort/ort-wasm-simd-threaded.mjs'],
  ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'public/pdf.worker.min.mjs'],
];
for (const [de, a] of copias) {
  const origen = path.join(raiz, de), destino = path.join(raiz, a);
  if (!fs.existsSync(origen)) { console.error(`Falta ${de}. ¿Ejecutaste npm install?`); process.exit(1); }
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  const st = fs.existsSync(destino) && fs.statSync(destino);
  if (!st || st.size !== fs.statSync(origen).size) fs.copyFileSync(origen, destino);
}
console.log('Modelos de OCR listos en public/');
