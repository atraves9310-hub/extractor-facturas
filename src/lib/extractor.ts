// Extrae Empresa emisora, RNC, Subtotal, ITBIS y Total del texto OCR de
// una factura dominicana. Es código puro (sin navegador), para poder
// probarlo también con Node contra el lote de facturas reales.

import { corregirRnc, documentoValido } from './rnc.ts';

export type Caja = { x0: number; y0: number; x1: number; y1: number };
export type Linea = { text: string; bbox: Caja; conf?: number };
export type PaginaOCR = { w: number; h: number; lines: Linea[] };

export type Resultado = {
  emisor: string | null;
  rnc: string | null;
  subtotal: number | null;
  itbis: number | null;
  total: number | null;
  cuadra: boolean; // subtotal + ITBIS = total
  revisar: boolean; // falta RNC o total, o no cuadra
  motivos: string[];
};

export type Opciones = {
  // RNC propios (el comprador). Nunca se toman como RNC del emisor.
  rncPropios?: string[];
  // Memoria de proveedores aprendida de correcciones: RNC -> nombre.
  proveedores?: Record<string, string>;
};

const quitarAcentos = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const norm = (s: string) => quitarAcentos(s).toUpperCase();

// ---------------------------------------------------------------- montos

type Monto = { valor: number; x: number; texto: string; dudoso: boolean };

// Lee los montos de un texto. Acepta 1,234.56 / 1.234,56 / 1234.56 / .00
// y, si el OCR se comió el punto decimal (p. ej. "211864"), propone el
// valor /100 marcado como dudoso.
export function leerMontos(texto: string): Monto[] {
  const t = texto
    .replace(/(\d)\s*([,.])\s+(\d{2,3})\b/g, '$1$2$3') // "2,118 .64" / "9, 200"
    .replace(/(?<=\d)[Oo]|[Oo](?=\d)/g, '0')
    .replace(/(?<=\d)[lI](?=\d)/g, '1')
    .replace(/(?<=\d)[Ss](?=\d)/g, '5');
  const out: Monto[] = [];
  const re = /(?<![\d/:-])(-?\d{1,3}(?:[,.]\d{3})+(?:[.,]\d{1,4})?|-?\d+[.,]\d{1,4}|[.,]\d{2}|\d{3,9})(?![\d/:]|-\d)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const raw = m[1];
    let v: number;
    let dudoso = false;
    if (/^-?\d{3,9}$/.test(raw)) {
      v = Number(raw) / 100; // se perdió el punto decimal
      dudoso = true;
    } else {
      const seps = raw.match(/[.,]/g) ?? [];
      const ult = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(','));
      const tras = raw.slice(ult + 1);
      const soloMiles = tras.length === 3 && (seps.length > 1 ? new Set(seps).size === 1 : true) && !raw.startsWith('.') && !raw.startsWith(',');
      if (soloMiles && !/^-?0[.,]/.test(raw)) v = Number(raw.replace(/[.,]/g, ''));
      else v = Number(`${raw.slice(0, ult).replace(/[.,]/g, '') || '0'}.${tras}`);
      if (tras.length === 1) dudoso = true;
    }
    if (Number.isFinite(v)) out.push({ valor: Math.round(v * 100) / 100, x: m.index, texto: raw, dudoso });
  }
  return out;
}

type Etiqueta = 'subtotal' | 'itbis' | 'total';

function lev(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// ¿Aparece la palabra clave (con hasta `tol` errores de OCR) dentro del texto?
function contiene(texto: string, clave: string, tol: number): boolean {
  if (texto.includes(clave)) return true;
  const k = clave.length;
  const rango = k <= 5 ? [k] : [k - 1, k, k + 1]; // palabras cortas: solo sustituciones
  for (const L of rango)
    for (let i = 0; i + L <= texto.length; i++) if (lev(texto.slice(i, i + L), clave) <= tol) return true;
  return false;
}

// Texto en mayúsculas, solo letras, sin espacios ("Sub - Total:" -> "SUBTOTAL").
const compacto = (s: string) => norm(s).replace(/[^A-Z]/g, '');

function clasificar(linea: string): Etiqueta | null {
  const s = norm(linea);
  const c = compacto(linea);
  if (c.length < 4) return null;
  if (/EXENTOSDE|EXENTOSDEL|ARTICULOS|MARCADOS|NOGRAVADOSCON|DESGLOSE|BULTOS|VENDIDO|TASA|CANTIDADTOTAL|PRODUCTOS|CALIDADDECLIENTE|CERTIFICO|MONTOTOTALY/.test(c)) return null;
  if (/US\$|USD/.test(s) && /RD\$|DOP/.test(s)) return null;
  if (contiene(c, 'SUBTOTAL', 2) || c.includes('VALORBRUTO')) return 'subtotal';
  if (contiene(c, 'ITBIS', 1) || contiene(c, 'IMPUESTO', 2) || /ITAGRO|EXTI/.test(c)) return 'itbis';
  if (contiene(c, 'TOTAL', 1) || /NETO|NFTO|MONTOAPAGAR|APAGAR|TFACTURADO/.test(c)) return 'total';
  return null;
}

function prioridadTotal(linea: string): number {
  const c = compacto(linea);
  if (/PAGADO|PAGO(?!AR)|EFECTIVO|TARJETA|MASTERCARD|VISA|TRANSFERENCIA|CAMBIO|DEVUELTA/.test(c) && !/TOTALAPAGAR|MONTOAPAGAR/.test(c)) return 0;
  if (/APAGAR|TOTALNETO|GRAL|GENERAL|FACT|MONTOTOTAL|TOTALUSD|TOTALDOP|TOTALRD/.test(c)) return 3;
  if (/\$/.test(linea)) return 3;
  if (/NETO/.test(c)) return 2;
  return 1;
}

type Cand = { tipo: Etiqueta; valor: number; dudoso: boolean; y: number; prio: number; par?: number };

// Montos de una línea etiquetada: los de la propia línea a la derecha de la
// etiqueta y, si no hay, los de líneas a la derecha en la misma altura.
function montosDeEtiqueta(lin: Linea, todas: Linea[]): Monto[] {
  // quita porcentajes ("18.00%", "0.00%") para no confundirlos con montos
  const t = lin.text.replace(/\d+(?:[.,]\d+)?\s*[%8]\s*$|\d+(?:[.,]\d+)?\s*%/g, (m) => (m.includes('%') || /^0[.,]00?8$/.test(m.trim()) || /^18[.,]00?8$/.test(m.trim()) ? ' ' : m));
  // los montos van después de la última letra de la etiqueta
  const ultLetra = t.search(/[A-Za-z][^A-Za-z]*$/);
  const propios = leerMontos(ultLetra >= 0 ? t.slice(ultLetra + 1) : t).filter((m) => !(m.dudoso && m.texto.length < 3));
  if (propios.length) return propios;
  const cy = (lin.bbox.y0 + lin.bbox.y1) / 2;
  const alto = lin.bbox.y1 - lin.bbox.y0;
  const dy = (o: Linea) => Math.abs((o.bbox.y0 + o.bbox.y1) / 2 - cy);
  const vecinas = todas
    .filter((o) => o !== lin && o.bbox.x0 >= lin.bbox.x1 - 5 && dy(o) < alto * 0.9)
    .sort((a, b) => dy(a) - dy(b) || a.bbox.x0 - b.bbox.x0);
  for (const v of vecinas) {
    if (clasificar(v.text)) break;
    const ms = leerMontos(v.text);
    if (ms.length) return ms;
  }
  return [];
}

const casi = (a: number, b: number) => Math.abs(a - b) <= 0.051;

// Diferencia en dígitos entre dos montos con el mismo número de cifras.
function difDigitos(a: number, b: number): number {
  const sa = a.toFixed(2), sb = b.toFixed(2);
  if (sa.length !== sb.length) return 99;
  let d = 0;
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) d++;
  return d;
}

function elegirMontos(cands: Cand[], motivos: string[]) {
  const S = cands.filter((c) => c.tipo === 'subtotal');
  const I = cands.filter((c) => c.tipo === 'itbis');
  const T = cands.filter((c) => c.tipo === 'total' && c.prio > 0);
  const Tpago = cands.filter((c) => c.tipo === 'total' && c.prio === 0);
  const Tt = T.length ? T : Tpago;

  type Combo = { s: number; i: number; t: number; score: number };
  let mejor: Combo | null = null;
  const probar = (s: number, i: number, t: number, score: number) => {
    if (s < 0 || i < 0 || t <= 0) return;
    if (i > s * 0.19 + 0.05 && i > 0) return; // el ITBIS no pasa del 18 %
    if (!mejor || score > mejor.score) mejor = { s, i, t, score };
  };
  const pen = (c: Cand) => (c.dudoso ? 1.5 : 0);

  // 0) "TOTAL 3,223.22 21,130.00": ITBIS y total en la misma línea
  for (const t of Tt) if (t.par !== undefined) probar(Math.round((t.valor - t.par) * 100) / 100, t.par, t.valor, 13 + t.prio);
  // 1) combinaciones que cuadran: S + I = T
  for (const t of Tt) for (const s of S) {
    for (const i of I) if (casi(s.valor + i.valor, t.valor)) probar(s.valor, i.valor, t.valor, 10 + t.prio - pen(s) - pen(i) - pen(t));
    if (casi(s.valor, t.valor)) probar(s.valor, 0, t.valor, 8 + t.prio - pen(s) - pen(t) + (I.some((i) => i.valor === 0) ? 1 : 0));
  }
  // 2) total con ITBIS y sin subtotal: S = T - I
  for (const t of Tt) for (const i of I) if (t.valor > i.valor) probar(Math.round((t.valor - i.valor) * 100) / 100, i.valor, t.valor, 6 + t.prio - pen(i) - pen(t));
  // 3) se leyeron dos de los tres y el tercero difiere en una cifra: se corrige
  for (const s of S) for (const i of I) {
    const imp = Math.round((s.valor + i.valor) * 100) / 100;
    for (const t of Tt) if (difDigitos(imp, t.valor) === 1) probar(s.valor, i.valor, imp, 5 - pen(s) - pen(i));
  }
  for (const t of Tt) for (const i of I) for (const s of S) {
    const imp = Math.round((t.valor - i.valor) * 100) / 100;
    if (difDigitos(imp, s.valor) === 1) probar(imp, i.valor, t.valor, 5 - pen(t) - pen(i));
  }
  if (mejor) return { ...(mejor as Combo), cuadra: true };

  // 4) sin cuadre: el total de mayor prioridad (el último en la página)
  motivos.push('Los montos no cuadran (subtotal + ITBIS ≠ total)');
  const orden = (a: Cand, b: Cand) => b.prio - a.prio || pen(a) - pen(b) || b.y - a.y;
  const t = [...Tt].sort(orden)[0];
  const s = [...S].sort(orden)[0];
  const i = [...I].sort(orden)[0];
  let sv = s?.valor ?? null, iv = i?.valor ?? null;
  const tv = t?.valor ?? null;
  if (tv !== null && sv === null && iv === null) { sv = tv; iv = 0; motivos.push('Sin subtotal ni ITBIS: se asume exento'); }
  return { s: sv, i: iv, t: tv, cuadra: false };
}

// ---------------------------------------------------------------- RNC

const RE_RNC = /(?<!\d)(\d[\d\s.-]{6,14}\d)(?!\d)/g;

function candidatosRnc(texto: string, flexible = false): string[] {
  const out: string[] = [];
  // letras que el OCR confunde con dígitos dentro de un número
  const mapa: Record<string, string> = { O: '0', o: '0', Q: '0', D: '0', I: '1', l: '1', '|': '1', i: '1', Z: '2', S: '5', s: '5', G: '6', B: '8', g: '9' };
  const t = texto.replace(/(?<=\d)[OoQDIl|iZSsGBg](?=[\d\s.-]*\d)|(?<=[ :])[Il](?=\d{3})/g, (ch) => mapa[ch] ?? ch);
  let m: RegExpExecArray | null;
  while ((m = RE_RNC.exec(t))) {
    const d = m[1].replace(/\D/g, '');
    if (d.length === 9 || d.length === 11 || (flexible && d.length >= 8 && d.length <= 12)) out.push(d);
  }
  return out;
}

function esTelefono(d: string) {
  return /^1?(809|829|849)\d{7}$/.test(d) || /^(\d)\1+$/.test(d);
}

// Un número leído a medias ("30333629", "130333029") se asocia a un RNC ya
// conocido si difiere en un dígito como mucho.
function rncConocido(d: string, conocidos: string[]): string | null {
  if (d.length < 8 || d.length > 12) return null;
  const hits = conocidos.filter((k) => lev(d, k) <= 1);
  return hits.length === 1 ? hits[0] : null;
}

function buscarRnc(lineas: Linea[], h: number, propios: Set<string>, motivos: string[], conocidos: string[] = []) {
  type C = { rnc: string; score: number; idx: number };
  const cands: C[] = [];
  lineas.forEach((l, idx) => {
    const n = norm(l.text);
    const etiqueta = /R\.?\s?N\.?\s?C|RNC|R N C|RUC|CED/.test(n);
    const cliente = /CLIENTE|RNC\/CED|RNC DEL CLIENTE|VENDIDO|NC\/CED|CEDULA/.test(n);
    for (const raw of candidatosRnc(l.text, conocidos.length > 0)) {
      if (esTelefono(raw)) continue;
      let rnc: string | null = raw;
      let score = 0;
      const conocido = rncConocido(raw, conocidos);
      if (conocido) { rnc = conocido; score += 2; }
      else if (!documentoValido(raw)) {
        rnc = raw.length === 9 ? corregirRnc(raw) : null;
        if (!rnc) continue;
        score -= 2;
      }
      if (propios.has(rnc)) continue;
      if (etiqueta) score += 4;
      if (cliente) score -= 3;
      const y = (l.bbox.y0 + l.bbox.y1) / 2 / h;
      if (!etiqueta && y > 0.4) continue; // números sueltos abajo: códigos, no RNC
      if (/TEL|FAX|CEL|WHATSAPP|NCF|FACTURA|CODIGO|VALIDACION|PEDIDO|ORDEN|AUT/.test(n) && !etiqueta) continue;
      score += y < 0.35 ? 3 : y < 0.6 ? 0 : -1;
      if (rnc.length === 11) score -= 1; // cédula: menos común como emisor
      cands.push({ rnc, score, idx });
    }
  });
  // un RNC que se repite (cabecera y pie) gana puntos
  for (const c of cands) if (cands.filter((o) => o.rnc === c.rnc).length > 1) c.score += 1;
  cands.sort((a, b) => b.score - a.score || a.idx - b.idx);
  if (!cands.length) { motivos.push('No se encontró el RNC del emisor'); return { rnc: null, idx: -1 }; }
  return { rnc: cands[0].rnc, idx: cands[0].idx };
}

// ---------------------------------------------------------------- emisor

const NO_EMISOR = [
  'FACTURA', 'CREDITO', 'FISCAL', 'ELECTRONIC', 'ORIGINAL', 'COPIA', 'CLIENTE', 'VENDIDO', 'RNC', 'NCF',
  'FECHA', 'TEL', 'FAX', 'CALLE', 'AV.', 'AVE', 'AUT.', 'CARRETERA', 'KM', 'SANTO DOMINGO', 'REPUBLICA',
  'DOMINICANA SAGDOM', 'SERVI AGRO', 'SAGDOM', 'PAGINA', 'PAG.', 'VALID', 'VENCE', 'CONTADO', 'CREDITO',
  'IMPORTE', 'CANTIDAD', 'PRECIO', 'SUBTOTAL', 'ITBIS', 'DESCRIPCION', 'TOTAL', 'HORA', 'NUMERO', 'DOCUMENTO',
  'INFO@', '@', 'WWW', '.COM', 'DIRECCION', 'CENTRO DE', 'DESPACHO', 'PROV', 'ESQ', 'SECTOR', 'CONTACTENOS',
  'VENTAS DE', 'CODIGO', 'SEGURIDAD', 'ORDEN', 'NOMBRE', 'RAZON SOCIAL', 'BANI', 'SALCEDO', 'MOCA', 'HERRERA',
  'TECNOLOGIA', 'SOMOS', 'DANDO FORMA', 'NUESTRO COMPROMISO', 'PRIMEROS EN', 'ALL ABOUT', 'BETTER',
];
const SUFIJO = /\b(S\.?\s?R\.?\s?L\.?|S\.?\s?A\.?S?\.?|E\.?\s?I\.?\s?R\.?\s?L?\.?|C\.?\s?POR\s?A\.?|SRL|EIRL)\s*[.,]?\s*$/;
const GIRO = /DISTRIBUIDORA|AGRO|VETERINARI|FERTILIZANTE|ALIMENTOS|PLASTICOS|COMERCIAL|FARMACIA|FERRETERIA|SUPLI|IMPORTADORA|INDUSTRIA|TIENDA|GRUPO|CENTRO/;

function limpiarNombre(t: string) {
  return t.replace(/^[^A-Za-zÁÉÍÓÚÑáéíóúñ"]+/, '').replace(/[|_=~*<>«»]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function buscarEmisor(lineas: Linea[], h: number, idxRnc: number) {
  type C = { texto: string; score: number };
  const cands: C[] = [];
  // el emisor va antes del bloque del cliente (comprador)
  const cliente = lineas.find((l) => l.bbox.y0 / h < 0.6 && /SERVI|SAGDOM|CLIENTE|VENDIDOA|RAZONSOCIAL/.test(compacto(l.text)) );
  const corte = cliente ? Math.max(cliente.bbox.y0 / h, 0.12) : 0.35;
  lineas.forEach((l, idx) => {
    const y = l.bbox.y0 / h;
    if (y >= corte + 0.005) return;
    const crudo = l.text;
    const nCrudo = norm(crudo);
    // correo del encabezado: info@agromarva.com.do -> AGROMARVA (último recurso)
    const correo = nCrudo.replace(/\s/g, '').match(/(?:INFO|VENTAS|FACTURACION)?[@G0O]?([A-Z]{4,})\.?COM/);
    if (correo && /COM/.test(nCrudo) && !/GMAIL|HOTMAIL|YAHOO|OUTLOOK/.test(nCrudo)) {
      const dom = correo[1].replace(/^(INFO|VENTAS)/, '');
      if (dom.length >= 4) cands.push({ texto: dom, score: 1 });
      return;
    }
    const texto = limpiarNombre(crudo.replace(/R\.?\s?N\.?\s?C.*$/i, ''));
    const n = norm(texto);
    const letras = n.replace(/[^A-Z]/g, '');
    if (letras.length < 4) return;
    if (letras.length / Math.max(n.replace(/\s/g, '').length, 1) < 0.75) return;
    const tieneSufijo = SUFIJO.test(n) || /(SRL|SRI|EIRL|S\.A\.?)$/.test(n.replace(/\s/g, ''));
    if (NO_EMISOR.some((p) => n.includes(p)) && !tieneSufijo) return;
    if (/SERVI|SAGDOM|AGROVETERINARIA ?DOMINICAN|INFO|PAG|PEGINA|CAJERO|CONDICION|VENDEDOR|UNITARIO|VALOR|CONTACT|CONT CTENOS|GRACIAS|NEGOCIOS|COMPROMISO|SUB |GRAVADO|EXENTO|NETO|LINEA|MONEDA|TRANSPORTE|CHOFER|ORDEN|DIRECCION|CRECE|TAMARINDO|UNIDAD|DESCRIPCION/.test(n)) return;
    let score = 0;
    if (tieneSufijo) score += 6;
    if (GIRO.test(n)) score += 2;
    if (/:/.test(texto)) score -= 3;
    if (/\d/.test(texto)) score -= 2;
    if (idxRnc >= 0 && idx < idxRnc && idxRnc - idx <= 3) score += 3 - (idxRnc - idx) * 0.5;
    if (idxRnc >= 0 && idx === idxRnc) score += 2;
    score += (1 - y) * 3; // más arriba, mejor
    const alto = (l.bbox.y1 - l.bbox.y0) / h;
    score += Math.min(alto * 60, 2); // letra más grande, mejor
    if ((l.conf ?? 80) < 50) score -= 2;
    cands.push({ texto: arreglarSufijo(texto), score });
  });
  cands.sort((a, b) => b.score - a.score);
  return cands[0]?.texto ?? null;
}

// "AGROMARVAS.R.L" -> "AGROMARVA S.R.L"
function arreglarSufijo(t: string) {
  return t.replace(/([A-Za-z]{3,})(S\.?R\.?[LIl1]\.?|S\.A\.?)$/, '$1 $2').replace(/\bS\.?R\.?[Il1]\.?$/, 'S.R.L');
}

// ---------------------------------------------------------------- principal

export function extraer(p: PaginaOCR, op: Opciones = {}): Resultado {
  const motivos: string[] = [];
  const propios = new Set((op.rncPropios ?? []).map((r) => r.replace(/\D/g, '')));
  const lineas = p.lines.filter((l) => l.text.trim());

  const conocidos = Object.keys(op.proveedores ?? {});
  const { rnc, idx } = buscarRnc(lineas, p.h, propios, motivos, conocidos);
  let rncFinal = rnc;
  let emisor = rnc && op.proveedores?.[rnc] ? op.proveedores[rnc] : null;
  if (!emisor) emisor = buscarEmisor(lineas, p.h, idx);
  // sin RNC legible pero con un nombre que coincide con un proveedor conocido
  if (!rncFinal && emisor && op.proveedores) {
    const a = compacto(emisor).replace(/(SRL|SRI|SA|EIRL)$/, '');
    const hits = Object.entries(op.proveedores).filter(([, nom]) => {
      const b = compacto(nom).replace(/(SRL|SRI|SA|EIRL)$/, '');
      return a.length >= 5 && (b.includes(a) || a.includes(b) || lev(a, b) <= Math.max(1, Math.round(b.length * 0.2)));
    });
    if (hits.length === 1) {
      rncFinal = hits[0][0];
      emisor = hits[0][1];
      motivos.splice(motivos.indexOf('No se encontró el RNC del emisor'), 1);
      motivos.push('RNC tomado de la memoria de proveedores por el nombre');
    }
  }

  const cands: Cand[] = [];
  for (const l of lineas) {
    const tipo = clasificar(l.text);
    if (!tipo) continue;
    const prio = tipo === 'total' ? prioridadTotal(l.text) : 1;
    const ms = montosDeEtiqueta(l, lineas);
    for (const m of ms) cands.push({ tipo, valor: Math.abs(m.valor), dudoso: m.dudoso, y: l.bbox.y0, prio });
    // "TOTAL A PAGAR 3,223.22 21,130.00": el monto menor puede ser el ITBIS
    if (tipo !== 'itbis' && ms.length >= 2 && ms.length <= 3) {
      const max = Math.max(...ms.map((m) => m.valor));
      for (const m of ms) if (m.valor < max && m.valor > 0 && m.valor <= max * 0.19) {
        cands.push({ tipo: 'itbis', valor: m.valor, dudoso: true, y: l.bbox.y0, prio: 1 });
        if (tipo === 'total' && prio > 0) cands.push({ tipo: 'total', valor: max, dudoso: false, y: l.bbox.y0, prio, par: m.valor });
      }
    }
  }
  const { s, i, t, cuadra } = elegirMontos(cands, motivos);
  if (t === null) motivos.push('No se encontró el total');
  if (!emisor) motivos.push('No se encontró el nombre del emisor');

  return {
    emisor,
    rnc: rncFinal,
    subtotal: s ?? null,
    itbis: i ?? null,
    total: t ?? null,
    cuadra,
    revisar: !rncFinal || !emisor || t === null || !cuadra,
    motivos,
  };
}
