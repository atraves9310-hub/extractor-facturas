// Datos que la app guarda en este navegador (localStorage).
import { PROVEEDORES_INICIALES } from '../data/proveedores.ts';

const CLAVE_PROV = 'facturas.proveedores';
const CLAVE_CONF = 'facturas.config';
const CLAVE_DOCS = 'facturas.documentos';

export type Config = { rncPropios: string[] };
export const CONFIG_INICIAL: Config = { rncPropios: ['133669129'] };

function leer<T>(clave: string, porDefecto: T): T {
  try {
    const v = localStorage.getItem(clave);
    return v ? (JSON.parse(v) as T) : porDefecto;
  } catch {
    return porDefecto;
  }
}
const guardar = (clave: string, v: unknown) => localStorage.setItem(clave, JSON.stringify(v));

export const leerProveedores = () => ({ ...PROVEEDORES_INICIALES, ...leer<Record<string, string>>(CLAVE_PROV, {}) });
export function aprenderProveedor(rnc: string, nombre: string) {
  const p = leer<Record<string, string>>(CLAVE_PROV, {});
  p[rnc] = nombre;
  guardar(CLAVE_PROV, p);
}
export const leerConfig = () => leer<Config>(CLAVE_CONF, CONFIG_INICIAL);
export const guardarConfig = (c: Config) => guardar(CLAVE_CONF, c);
export const leerDocumentos = <T,>() => leer<T[]>(CLAVE_DOCS, []);
export const guardarDocumentos = (d: unknown[]) => {
  try {
    guardar(CLAVE_DOCS, d);
  } catch {
    // sin espacio: se guardan sin las miniaturas
    guardar(CLAVE_DOCS, (d as { vista?: string }[]).map((x) => ({ ...x, vista: undefined })));
  }
};
