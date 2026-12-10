// OCR en el navegador con PaddleOCR (PP-OCRv4) sobre ONNX Runtime Web.
// Nada sale del equipo: la imagen se procesa en la propia pestaña.

import Ocr from '@gutenye/ocr-browser';
import * as ort from 'onnxruntime-web';
import type { Linea, PaginaOCR } from './extractor.ts';

// Los archivos de ONNX Runtime se sirven aparte desde /ort/ (los copia
// scripts/copiar-modelos.mjs); así sus hilos no cargan el código de la app.
ort.env.wasm.wasmPaths = new URL('ort/', document.baseURI).href;

type Motor = Awaited<ReturnType<typeof Ocr.create>>;
let motor: Promise<Motor> | null = null;

// Descarga un modelo. Si el servidor no sirve .onnx (p. ej. la vista previa
// en Claude), lo toma de una copia en base64 (.onnx.b64.txt). Devuelve una
// URL blob: para que el motor lo lea sin volver a descargarlo.
async function urlModelo(nombre: string): Promise<string> {
  const base = new URL(`models/${nombre}`, document.baseURI).href;
  let r = await fetch(base).catch(() => null);
  let datos: Blob;
  if (r && r.ok && !(r.headers.get('content-type') ?? '').includes('text/html')) {
    datos = await r.blob();
  } else {
    r = await fetch(`${base}.b64.txt`);
    if (!r.ok) throw new Error(`No se pudo descargar el modelo ${nombre}`);
    const b64 = (await r.text()).trim();
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    datos = new Blob([bytes]);
  }
  return URL.createObjectURL(datos);
}

export function cargarMotor(): Promise<Motor> {
  motor ??= (async () => {
    const [det, rec] = await Promise.all([urlModelo('det.onnx'), urlModelo('rec.onnx')]);
    return Ocr.create({
      models: {
        detectionPath: det,
        recognitionPath: rec,
        dictionaryPath: new URL('models/keys.txt', document.baseURI).href,
      },
    });
  })().catch((e) => {
    motor = null; // permite reintentar
    throw e;
  });
  return motor;
}

// Dibuja la imagen girada y reducida (lado mayor 1600 px, como en las pruebas).
function lienzo(img: CanvasImageSource & { width: number; height: number }, giro: number, ladoMax = 1600) {
  const k = Math.min(1, ladoMax / Math.max(img.width, img.height));
  const w = Math.round(img.width * k), h = Math.round(img.height * k);
  const c = document.createElement('canvas');
  const vertical = giro % 180 !== 0;
  c.width = vertical ? h : w;
  c.height = vertical ? w : h;
  const ctx = c.getContext('2d')!;
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((giro * Math.PI) / 180);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  return c;
}

type Texto = { text: string; mean: number; box: number[][] };

// Puntuación de legibilidad: líneas con palabras y buena confianza.
const puntuar = (ts: Texto[]) => ts.filter((t) => t.mean > 0.8 && /[A-Za-z]{3,}/.test(t.text)).length;

export type Lectura = { pagina: PaginaOCR; vista: string; giro: number };

// Lee una imagen probando el giro: primero derecho y, si se lee mal,
// a 90°, 270° y 180° (muchas fotos de WhatsApp vienen de lado).
export async function leerImagen(img: CanvasImageSource & { width: number; height: number }): Promise<Lectura> {
  const ocr = await cargarMotor();
  let mejor: { giro: number; s: number; textos: Texto[]; w: number; h: number; c: HTMLCanvasElement } | null = null;
  for (const giro of [0, 90, 270, 180]) {
    const c = lienzo(img, giro);
    const r = await ocr.detect(c.toDataURL('image/png'));
    const textos = r.texts as Texto[];
    const s = puntuar(textos);
    if (!mejor || s > mejor.s) mejor = { giro, s, textos, w: r.resizedImageWidth, h: r.resizedImageHeight, c };
    if (giro === 0 && s > 15) break;
  }
  const m = mejor!;
  const lines: Linea[] = m.textos.map((t) => {
    const xs = t.box.map((p) => p[0]), ys = t.box.map((p) => p[1]);
    return { text: t.text, conf: t.mean * 100, bbox: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
  });
  return { pagina: { w: m.w, h: m.h, lines }, vista: m.c.toDataURL('image/jpeg', 0.7), giro: m.giro };
}

export async function archivoAImagen(f: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

// Cada página de un PDF se trata como una factura aparte.
export async function pdfAImagenes(f: File): Promise<HTMLCanvasElement[]> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', document.baseURI).href;
  const doc = await pdfjs.getDocument({ data: await f.arrayBuffer() }).promise;
  const out: HTMLCanvasElement[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const pag = await doc.getPage(i);
    const vp = pag.getViewport({ scale: 2 });
    const c = document.createElement('canvas');
    c.width = vp.width;
    c.height = vp.height;
    await pag.render({ canvas: c, canvasContext: c.getContext('2d')!, viewport: vp }).promise;
    out.push(c);
  }
  return out;
}
