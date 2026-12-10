// Validación del RNC dominicano (9 dígitos) y la cédula (11 dígitos)
// con su dígito verificador. Sirve para descartar lecturas erróneas del OCR.

export function rncValido(rnc: string): boolean {
  if (!/^\d{9}$/.test(rnc)) return false;
  const pesos = [7, 9, 8, 6, 5, 4, 3, 2];
  let suma = 0;
  for (let i = 0; i < 8; i++) suma += Number(rnc[i]) * pesos[i];
  const resto = suma % 11;
  const dv = resto === 0 ? 2 : resto === 1 ? 1 : 11 - resto;
  return dv === Number(rnc[8]);
}

export function cedulaValida(ced: string): boolean {
  if (!/^\d{11}$/.test(ced)) return false;
  let suma = 0;
  for (let i = 0; i < 10; i++) {
    let p = Number(ced[i]) * (i % 2 === 0 ? 1 : 2);
    if (p > 9) p -= 9;
    suma += p;
  }
  return (10 - (suma % 10)) % 10 === Number(ced[10]);
}

export function documentoValido(n: string): boolean {
  return rncValido(n) || cedulaValida(n);
}

// Confusiones típicas del OCR entre dígitos parecidos.
const PARECIDOS: Record<string, string[]> = {
  '0': ['8', '6', '9'], '1': ['7', '4'], '2': ['7'], '3': ['8', '5', '9'],
  '4': ['1'], '5': ['6', '3', '8'], '6': ['5', '8', '0'], '7': ['1', '2'],
  '8': ['3', '6', '0', '9'], '9': ['8', '0', '3'],
};

// Si un RNC de 9 dígitos no valida, prueba a cambiar un solo dígito por uno
// parecido. Solo devuelve una corrección si hay exactamente una posible.
export function corregirRnc(rnc: string): string | null {
  if (rncValido(rnc)) return rnc;
  if (!/^\d{9}$/.test(rnc)) return null;
  const opciones = new Set<string>();
  for (let i = 0; i < 9; i++) {
    for (const d of PARECIDOS[rnc[i]] ?? []) {
      const c = rnc.slice(0, i) + d + rnc.slice(i + 1);
      if (rncValido(c)) opciones.add(c);
    }
  }
  return opciones.size === 1 ? [...opciones][0] : null;
}
