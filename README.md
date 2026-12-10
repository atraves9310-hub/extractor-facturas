# Extractor de facturas

App web que lee fotos o PDF de facturas dominicanas y saca **empresa emisora, RNC, subtotal, ITBIS y total**. Se sube un lote (100 o más), se procesan solas una tras otra, y al final se exporta todo a Excel.

Todo ocurre en el navegador: las facturas no se suben a ningún servidor. Por eso se puede publicar gratis en Vercel como sitio estático, sin backend ni base de datos.

## Cómo funciona

1. **Lectura (OCR):** PaddleOCR PP-OCRv4 corriendo en el navegador con ONNX Runtime Web. Si la foto viene de lado, prueba girarla 90°, 270° o 180°.
2. **Extracción:** reglas para facturas dominicanas (`src/lib/extractor.ts`):
   - El RNC se valida con su dígito verificador, y se ignora el RNC de tu propia empresa (el comprador).
   - Los montos se buscan junto a sus etiquetas (Sub-Total, ITBIS, Total a pagar, Monto a pagar, Neto…), tolerando errores de OCR.
   - Se elige la combinación en la que **subtotal + ITBIS = total**. Si no cuadra, la factura va a **Revisar**.
3. **Memoria de proveedores:** la app recuerda RNC → nombre. Viene con los 20 proveedores del lote de prueba, y cada vez que corriges un nombre o un RNC aprende uno más. Eso arregla RNC mal leídos (un dígito borroso) y nombres mal escritos.
4. **Estados:** *Lista* si tiene RNC, nombre y total, y los montos cuadran. Si no, *Revisar*, con el motivo.

## Resultados con las 64 facturas reales

Cada factura se revisó a mano para tener el valor correcto (`datos/etiquetas.csv`). Algunas no cuentan para un campo: 7 no tienen RNC legible (manuscritas, tapadas por un sello o una perforación), y una es la página 1 de 2 sin totales.

| Campo | Sin memoria de proveedores | Con memoria* |
|---|---|---|
| Empresa emisora | 58 % | 77 % |
| RNC | 68 % | 95 % |
| Subtotal | 89 % | 89 % |
| ITBIS | 83 % | 83 % |
| Total | 84 % | 84 % |

\* Con memoria aprendida de las **otras** facturas, nunca de la misma, como pasa en el uso real después de corregir algunas.

Probado en Chrome con la app real, las 64 de una vez: **36 salieron "Lista" y ninguna tenía errores en los montos ni en el RNC. Las otras 28 quedaron en "Revisar".** Tardó 6,5 segundos por factura, contando la carga inicial del motor.

Dónde falla: fotos muy oscuras o arrugadas, facturas escritas a mano (no hay texto impreso que leer) y recibos donde las etiquetas y los valores quedan en columnas desalineadas.

Para volver a medir: `npm run evaluar` (usa `datos/ocr/` y `datos/etiquetas.csv`).

## Publicarla: StackBlitz → GitHub → Vercel

### 1. Subir el código a GitHub
1. En GitHub: **New repository**, ponle un nombre (por ejemplo `extractor-facturas`) y márcalo como **Private**, porque `datos/` contiene texto de tus facturas.
2. En el repositorio vacío: **uploading an existing file**, arrastra todo el contenido de esta carpeta (menos `node_modules` y `dist`, si existen) y pulsa **Commit changes**.

### 2. Editarla en StackBlitz (opcional)
1. Abre `https://stackblitz.com/github/TU_USUARIO/extractor-facturas`.
2. StackBlitz instala todo y arranca `npm run dev` solo.
3. Para guardar cambios en GitHub: botón **Commit** dentro de StackBlitz (te pedirá conectar tu cuenta de GitHub).

### 3. Publicar en Vercel
1. En vercel.com: **Add New → Project**, y luego **Import** el repositorio de GitHub.
2. Vercel detecta Vite solo. No hace falta cambiar nada ni poner variables de entorno.
3. **Deploy**. En uno o dos minutos te da la URL `algo.vercel.app`.
4. Cada vez que hagas *commit* en GitHub (desde StackBlitz o desde la web), Vercel publica la nueva versión sola.

## Para desarrollar en tu PC

```bash
npm install
npm run dev      # abre http://localhost:5173
npm run build    # genera dist/
```

`npm run dev` y `npm run build` copian antes los modelos de OCR (unos 30 MB) desde `node_modules` a `public/` con `scripts/copiar-modelos.mjs`. Por eso no están en el repositorio.

## Archivos

- `src/lib/extractor.ts`: reglas de extracción (sin dependencias del navegador).
- `src/lib/rnc.ts`: validación de RNC y cédula.
- `src/lib/ocr.ts`: OCR en el navegador, giro automático y PDF.
- `src/lib/memoria.ts`: proveedores, ajustes y facturas guardados en el navegador.
- `src/data/proveedores.ts`: proveedores iniciales (RNC → nombre).
- `src/App.tsx`: pantalla.
- `scripts/evaluar.ts`: mide la exactitud contra `datos/etiquetas.csv`.
- `scripts/ocr-lote.mjs`: pasa fotos nuevas por el mismo OCR en Node, para medirlas.

## Sobre RVL-CDIP

El dataset `aharley/rvl_cdip` solo dice qué tipo de documento es cada imagen (factura, carta, formulario…). No trae RNC, ITBIS ni totales, así que no sirve para enseñar a leer esos campos, y esta app no lo usa. Podría servir más adelante para un filtro previo ("¿esto es una factura?"), que es lo que hacía `entrenar_clasificador_facturas.py`.
