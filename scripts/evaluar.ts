// Mide la exactitud del extractor contra las facturas etiquetadas a mano.
// Uso: node scripts/evaluar.ts <carpeta_ocr_json> <etiquetas.csv> [salida.csv]
import fs from 'node:fs';
import path from 'node:path';
import { extraer } from '../src/lib/extractor.ts';

const [dirOcr, csvEtiq, salida] = process.argv.slice(2);
const filas = fs.readFileSync(csvEtiq, 'utf8').trim().split(/\r?\n/);
const cab = filas[0].split(',');
const etiq = filas.slice(1).map((f) => {
  const v = f.split(',');
  return Object.fromEntries(cab.map((c, i) => [c, v[i] ?? '']));
});

// Compara nombres sin espacios, puntos ni sufijos (SRL, SA, EIRL), tolerando
// pequeñas diferencias de OCR: "AGROMARVAS.R.L" = "AGROMARVA SRL".
const compacto = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z]/g, '').replace(/(SRL|SRI|SR|SA|EIRL|EIR)$/, '');
function lev(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
  return d[a.length][b.length];
}
function nombreOk(pred: string | null, real: string) {
  if (!pred) return false;
  const a = compacto(pred), b = compacto(real);
  if (a.length < 4) return false;
  if (b.includes(a) && a.length >= b.length * 0.6) return true;
  if (a.includes(b)) return a.length <= b.length * 1.5;
  return lev(a, b) <= Math.max(2, Math.round(b.length * 0.2));
}
const num = (s: string) => (s === '' ? null : Number(s));
const igual = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) < 0.015;

const campos = ['emisor', 'rnc', 'subtotal', 'itbis', 'total'] as const;
const aciertos: Record<string, number> = {}, evaluables: Record<string, number> = {};
let todosOk = 0, conTodos = 0, marcadasRevisar = 0, revisarConError = 0, okSinRevisar = 0, errorSinRevisar = 0;
const out: string[] = ['id,campo,real,predicho'];
for (const e of etiq) {
  const f = path.join(dirOcr, `${e.id}.json`);
  if (!fs.existsSync(f)) continue;
  const p = JSON.parse(fs.readFileSync(f, 'utf8'));
  // MEMORIA=1: simula la memoria de proveedores aprendida de las demás
  // facturas (nunca de la misma), como pasaría tras corregir algunas.
  const proveedores: Record<string, string> = {};
  if (process.env.MEMORIA) for (const o of etiq) if (o.id !== e.id && o.rnc) proveedores[o.rnc] = o.emisor;
  const r = extraer(p, { rncPropios: ['133669129'], proveedores });
  const ok: Record<string, boolean | null> = {
    emisor: nombreOk(r.emisor, e.emisor),
    rnc: e.rnc ? r.rnc === e.rnc : null,
    subtotal: e.subtotal ? igual(r.subtotal, num(e.subtotal)) : null,
    itbis: e.itbis ? igual(r.itbis, num(e.itbis)) : null,
    total: e.total ? igual(r.total, num(e.total)) : null,
  };
  let todo = true, completo = true;
  for (const c of campos) {
    if (ok[c] === null) { completo = false; continue; }
    evaluables[c] = (evaluables[c] ?? 0) + 1;
    if (ok[c]) aciertos[c] = (aciertos[c] ?? 0) + 1;
    else { todo = false; out.push([e.id, c, e[c], String(r[c] ?? '')].map((x) => `"${x}"`).join(',')); }
  }
  if (completo) { conTodos++; if (todo) todosOk++; }
  const hayError = campos.some((c) => ok[c] === false);
  if (r.revisar) { marcadasRevisar++; if (hayError) revisarConError++; }
  else if (hayError) errorSinRevisar++; else okSinRevisar++;
}
console.log('Campo      Aciertos');
for (const c of campos) console.log(c.padEnd(10), `${aciertos[c] ?? 0}/${evaluables[c] ?? 0}`.padEnd(8), `${(((aciertos[c] ?? 0) / (evaluables[c] || 1)) * 100).toFixed(0)} %`);
console.log(`Facturas con los 5 campos correctos: ${todosOk}/${conTodos}`);
console.log(`Marcadas "Revisar": ${marcadasRevisar} (de ellas con algún error: ${revisarConError})`);
console.log(`Aprobadas solas: ${okSinRevisar + errorSinRevisar} (correctas: ${okSinRevisar}, con algún error: ${errorSinRevisar})`);
if (salida) fs.writeFileSync(salida, out.join('\n'));
