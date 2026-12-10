// Pasa un lote de fotos por el mismo OCR que usa la app (PaddleOCR PP-OCRv4),
// pero en Node, y guarda el resultado en JSON para `npm run evaluar`.
//
// Solo hace falta para volver a medir con facturas nuevas. Requiere:
//   npm i -D @gutenye/ocr-node sharp
// Uso:
//   node scripts/ocr-lote.mjs <carpeta_salida> foto1.jpg foto2.jpg ...
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import Ocr from '@gutenye/ocr-node';

const [salida, ...fotos] = process.argv.slice(2);
fs.mkdirSync(salida, { recursive: true });
const ocr = await Ocr.create();

for (const f of fotos) {
  const id = path.basename(f).replace(/\.[^.]+$/, '');
  const destino = path.join(salida, `${id}.json`);
  if (fs.existsSync(destino)) continue;
  const m = await sharp(f).metadata();
  let mejor = null;
  // mismo criterio que la app: lado mayor 1600 px y se prueba el giro
  for (const giro of [0, 90, 270, 180]) {
    const tmp = path.join(salida, `.tmp_${id}_${giro}.png`);
    const k = Math.min(1, 1600 / Math.max(m.width, m.height));
    await sharp(f).rotate(giro).resize(Math.round((giro % 180 ? m.height : m.width) * k)).png().toFile(tmp);
    const r = await ocr.detect(tmp);
    fs.unlinkSync(tmp);
    const s = r.texts.filter((l) => l.mean > 0.8 && /[A-Za-z]{3,}/.test(l.text)).length;
    if (!mejor || s > mejor.s) mejor = { giro, s, r };
    if (giro === 0 && s > 15) break;
  }
  const lines = mejor.r.texts.map((l) => {
    const xs = l.box.map((p) => p[0]), ys = l.box.map((p) => p[1]);
    return { text: l.text, conf: l.mean * 100, bbox: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
  });
  fs.writeFileSync(destino, JSON.stringify({ rot: mejor.giro, w: mejor.r.resizedImageWidth, h: mejor.r.resizedImageHeight, lines }));
  console.log(id, `giro ${mejor.giro}°`, `${lines.length} líneas`);
}
