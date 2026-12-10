import { useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import { extraer } from './lib/extractor.ts';
import { archivoAImagen, cargarMotor, leerImagen, pdfAImagenes } from './lib/ocr.ts';
import { aprenderProveedor, guardarConfig, guardarDocumentos, leerConfig, leerDocumentos, leerProveedores } from './lib/memoria.ts';
import { exportarExcel } from './lib/excel.ts';
import { documentoValido } from './lib/rnc.ts';

type Estado = 'cola' | 'procesando' | 'ok' | 'revisar' | 'error';
type Doc = {
  id: string;
  archivo: string;
  estado: Estado;
  vista?: string;
  emisor: string;
  rnc: string;
  subtotal: number | null;
  itbis: number | null;
  total: number | null;
  motivos: string[];
  revisadaAMano?: boolean;
};
type Fuente = Blob | HTMLCanvasElement;

const fmt = (n: number | null) => (n === null ? '' : n.toLocaleString('es-DO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const aNumero = (s: string) => {
  const t = s.replace(/[^\d.,-]/g, '');
  if (!t) return null;
  const ult = Math.max(t.lastIndexOf('.'), t.lastIndexOf(','));
  const dec = ult >= 0 && t.length - ult - 1 <= 2;
  const v = dec ? Number(`${t.slice(0, ult).replace(/[.,]/g, '')}.${t.slice(ult + 1)}`) : Number(t.replace(/[.,]/g, ''));
  return Number.isFinite(v) ? v : null;
};
const nuevoId = () => Math.random().toString(36).slice(2, 10);

// Vuelve a decidir si una factura necesita revisión tras una edición a mano.
function reevaluar(d: Doc): Doc {
  const motivos: string[] = [];
  if (!d.rnc) motivos.push('Falta el RNC');
  else if (!documentoValido(d.rnc)) motivos.push('El RNC no es válido (dígito verificador)');
  if (!d.emisor) motivos.push('Falta la empresa emisora');
  if (d.total === null) motivos.push('Falta el total');
  if (d.total !== null && d.subtotal !== null && d.itbis !== null && Math.abs(d.subtotal + d.itbis - d.total) > 0.05)
    motivos.push('Subtotal + ITBIS no da el total');
  return { ...d, motivos, estado: motivos.length ? 'revisar' : 'ok' };
}

export default function App() {
  const [docs, setDocs] = useState<Doc[]>(() =>
    leerDocumentos<Doc>().map((d) => (d.estado === 'cola' || d.estado === 'procesando' ? { ...d, estado: 'error', motivos: ['Se cerró la página antes de procesarla: vuelve a subirla'] } : d)),
  );
  const [filtro, setFiltro] = useState<'todas' | 'revisar' | 'ok'>('todas');
  const [motor, setMotor] = useState<'sin cargar' | 'cargando' | 'listo' | 'error'>('sin cargar');
  const [ampliada, setAmpliada] = useState<Doc | null>(null);
  const [config, setConfig] = useState(leerConfig);
  const [verAjustes, setVerAjustes] = useState(false);
  const [arrastrando, setArrastrando] = useState(false);
  const fuentes = useRef(new Map<string, Fuente>());
  const ocupado = useRef(false);

  useEffect(() => guardarDocumentos(docs), [docs]);

  const actualizar = (id: string, cambio: Partial<Doc>) => setDocs((ds) => ds.map((d) => (d.id === id ? { ...d, ...cambio } : d)));

  // Cola: procesa una factura a la vez, en segundo plano, sin pulsar nada.
  useEffect(() => {
    if (ocupado.current) return;
    const sig = docs.find((d) => d.estado === 'cola');
    if (!sig) return;
    ocupado.current = true;
    actualizar(sig.id, { estado: 'procesando' });
    (async () => {
      try {
        if (motor !== 'listo') setMotor('cargando');
        await cargarMotor();
        setMotor('listo');
        const f = fuentes.current.get(sig.id);
        if (!f) throw new Error('Archivo no disponible');
        const img = f instanceof Blob ? await archivoAImagen(f) : f;
        const { pagina, vista } = await leerImagen(img);
        const r = extraer(pagina, { rncPropios: config.rncPropios, proveedores: leerProveedores() });
        fuentes.current.delete(sig.id);
        actualizar(sig.id, {
          vista,
          emisor: r.emisor ?? '',
          rnc: r.rnc ?? '',
          subtotal: r.subtotal,
          itbis: r.itbis,
          total: r.total,
          motivos: r.motivos,
          estado: r.revisar ? 'revisar' : 'ok',
        });
      } catch (e) {
        console.error(e);
        if (String(e).includes('onnx') || String(e).includes('fetch')) setMotor('error');
        actualizar(sig.id, { estado: 'error', motivos: [`No se pudo leer: ${(e as Error).message ?? e}`] });
      } finally {
        ocupado.current = false;
        setDocs((ds) => [...ds]); // despierta la cola
      }
    })();
  }, [docs, motor, config.rncPropios]);

  async function agregar(archivos: FileList | File[]) {
    const nuevos: Doc[] = [];
    for (const f of Array.from(archivos)) {
      const base: Omit<Doc, 'id' | 'archivo'> = { estado: 'cola', emisor: '', rnc: '', subtotal: null, itbis: null, total: null, motivos: [] };
      if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
        const paginas = await pdfAImagenes(f);
        paginas.forEach((c, i) => {
          const id = nuevoId();
          fuentes.current.set(id, c);
          nuevos.push({ ...base, id, archivo: paginas.length > 1 ? `${f.name} (pág. ${i + 1})` : f.name });
        });
      } else if (f.type.startsWith('image/')) {
        const id = nuevoId();
        fuentes.current.set(id, f);
        nuevos.push({ ...base, id, archivo: f.name });
      }
    }
    setDocs((ds) => [...nuevos, ...ds]);
  }

  function editar(d: Doc, campo: keyof Doc, valor: string) {
    const cambio: Partial<Doc> = ['subtotal', 'itbis', 'total'].includes(campo) ? { [campo]: aNumero(valor) } : { [campo]: valor.trim() };
    if (campo === 'rnc') cambio.rnc = valor.replace(/\D/g, '');
    const nuevo = reevaluar({ ...d, ...cambio, revisadaAMano: true });
    // si el RNC es de un proveedor conocido y no hay nombre, se completa
    if (campo === 'rnc' && nuevo.rnc && !nuevo.emisor) nuevo.emisor = leerProveedores()[nuevo.rnc] ?? '';
    // la app aprende: RNC -> nombre, para las próximas facturas de ese proveedor
    if (nuevo.rnc && nuevo.emisor && documentoValido(nuevo.rnc) && (campo === 'emisor' || campo === 'rnc')) aprenderProveedor(nuevo.rnc, nuevo.emisor);
    actualizar(d.id, reevaluar(nuevo));
  }

  const cuenta = useMemo(() => {
    const c = { total: docs.length, ok: 0, revisar: 0, cola: 0, error: 0 };
    for (const d of docs) {
      if (d.estado === 'ok') c.ok++;
      else if (d.estado === 'revisar') c.revisar++;
      else if (d.estado === 'error') c.error++;
      else c.cola++;
    }
    return c;
  }, [docs]);

  const visibles = docs.filter((d) => filtro === 'todas' || (filtro === 'ok' ? d.estado === 'ok' : d.estado === 'revisar' || d.estado === 'error'));
  const sumaTotal = docs.reduce((s, d) => s + (d.total ?? 0), 0);

  return (
    <div className="app">
      <header className="cabecera">
        <div>
          <h1>Extractor de facturas</h1>
          <p className="sub">Empresa emisora, RNC, subtotal, ITBIS y total. Todo se procesa en tu navegador.</p>
        </div>
        <div className="acciones">
          <button className="sec" onClick={() => setVerAjustes((v) => !v)}>Ajustes</button>
          <button
            disabled={!docs.some((d) => d.estado === 'ok' || d.estado === 'revisar')}
            onClick={() =>
              exportarExcel(
                docs
                  .filter((d) => d.estado === 'ok' || d.estado === 'revisar')
                  .map((d) => ({ archivo: d.archivo, emisor: d.emisor, rnc: d.rnc, subtotal: d.subtotal, itbis: d.itbis, total: d.total, estado: d.estado === 'ok' ? 'OK' : 'Revisar', notas: d.motivos.join('; ') })),
              )
            }
          >
            Exportar Excel
          </button>
        </div>
      </header>

      {verAjustes && (
        <section className="ajustes">
          <label>
            RNC de tu empresa (el comprador; nunca se toma como emisor). Separa varios con comas.
            <input
              defaultValue={config.rncPropios.join(', ')}
              onBlur={(e) => {
                const c = { rncPropios: e.target.value.split(/[,\s]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean) };
                setConfig(c);
                guardarConfig(c);
              }}
            />
          </label>
          <p className="nota">Proveedores recordados: {Object.keys(leerProveedores()).length}. Cada vez que corriges un nombre o un RNC, la app lo recuerda para las siguientes facturas de ese proveedor.</p>
          <button className="peligro" onClick={() => confirm('¿Borrar todas las facturas de la lista?') && setDocs([])}>Vaciar la lista</button>
        </section>
      )}

      <label
        className={`zona ${arrastrando ? 'activa' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setArrastrando(true); }}
        onDragLeave={() => setArrastrando(false)}
        onDrop={(e) => { e.preventDefault(); setArrastrando(false); agregar(e.dataTransfer.files); }}
      >
        <input type="file" accept="image/*,application/pdf" multiple onChange={(e) => e.target.files && agregar(e.target.files)} />
        <strong>Arrastra aquí las facturas o toca para elegirlas</strong>
        <span>Fotos (JPG, PNG) o PDF. Puedes subir un lote de 100: se procesan solas, una tras otra.</span>
      </label>

      {motor === 'cargando' && <div className="aviso">Cargando el motor de lectura (unos 30 MB, solo la primera vez)…</div>}
      {motor === 'error' && <div className="aviso error">No se pudo cargar el motor de lectura. Revisa la conexión y recarga la página.</div>}

      {docs.length > 0 && (
        <>
          <div className="resumen">
            <div className="tarjeta"><span>Facturas</span><b>{cuenta.total}</b></div>
            <div className="tarjeta ok"><span>Listas</span><b>{cuenta.ok}</b></div>
            <div className="tarjeta rev"><span>Revisar</span><b>{cuenta.revisar + cuenta.error}</b></div>
            <div className="tarjeta"><span>En cola</span><b>{cuenta.cola}</b></div>
            <div className="tarjeta"><span>Suma de totales</span><b>{fmt(sumaTotal)}</b></div>
          </div>

          <div className="filtros">
            {(['todas', 'revisar', 'ok'] as const).map((f) => (
              <button key={f} className={filtro === f ? 'act' : ''} onClick={() => setFiltro(f)}>
                {f === 'todas' ? 'Todas' : f === 'revisar' ? 'Por revisar' : 'Listas'}
              </button>
            ))}
          </div>

          <div className="lista">
            {visibles.map((d) => (
              <article key={d.id} className={`fila ${d.estado}`}>
                <button className="mini" onClick={() => d.vista && setAmpliada(d)} disabled={!d.vista} aria-label="Ver factura">
                  {d.vista ? <img src={d.vista} alt="" /> : <span className="spin" />}
                </button>
                <div className="datos">
                  <div className="linea1">
                    <span className="archivo" title={d.archivo}>{d.archivo}</span>
                    <span className={`chip ${d.estado}`}>
                      {{ cola: 'En cola', procesando: 'Leyendo…', ok: 'Lista', revisar: 'Revisar', error: 'Error' }[d.estado]}
                    </span>
                  </div>
                  {(d.estado === 'ok' || d.estado === 'revisar') && (
                    <div className="campos">
                      <Campo etiqueta="Empresa emisora" valor={d.emisor} ancho onCambio={(v) => editar(d, 'emisor', v)} />
                      <Campo etiqueta="RNC" valor={d.rnc} onCambio={(v) => editar(d, 'rnc', v)} />
                      <Campo etiqueta="Subtotal" valor={fmt(d.subtotal)} num onCambio={(v) => editar(d, 'subtotal', v)} />
                      <Campo etiqueta="ITBIS" valor={fmt(d.itbis)} num onCambio={(v) => editar(d, 'itbis', v)} />
                      <Campo etiqueta="Total" valor={fmt(d.total)} num onCambio={(v) => editar(d, 'total', v)} />
                    </div>
                  )}
                  {d.motivos.length > 0 && <p className="motivos">{d.motivos.join(' · ')}</p>}
                </div>
                <button className="quitar" onClick={() => setDocs((ds) => ds.filter((x) => x.id !== d.id))} aria-label="Quitar">×</button>
              </article>
            ))}
          </div>
        </>
      )}

      {ampliada && (
        <div className="modal" onClick={() => setAmpliada(null)}>
          <img src={ampliada.vista} alt={ampliada.archivo} />
        </div>
      )}
    </div>
  );
}

function Campo(p: { etiqueta: string; valor: string; num?: boolean; ancho?: boolean; onCambio: (v: string) => void }) {
  return (
    <label className={`campo ${p.ancho ? 'ancho' : ''}`}>
      <span>{p.etiqueta}</span>
      <input
        key={p.valor}
        defaultValue={p.valor}
        inputMode={p.num ? 'decimal' : undefined}
        className={p.num ? 'num' : ''}
        onBlur={(e) => e.target.value !== p.valor && p.onCambio(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </label>
  );
}
