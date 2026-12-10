// Exporta los resultados a un Excel (.xlsx).
export type FilaExcel = {
  archivo: string;
  emisor: string;
  rnc: string;
  subtotal: number | null;
  itbis: number | null;
  total: number | null;
  estado: string;
  notas: string;
};

export async function exportarExcel(filas: FilaExcel[]) {
  const ExcelJS = (await import('exceljs')).default;
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet('Facturas');
  hoja.columns = [
    { header: 'Archivo', key: 'archivo', width: 34 },
    { header: 'Empresa emisora', key: 'emisor', width: 38 },
    { header: 'RNC', key: 'rnc', width: 13 },
    { header: 'Subtotal', key: 'subtotal', width: 14, style: { numFmt: '#,##0.00' } },
    { header: 'ITBIS', key: 'itbis', width: 12, style: { numFmt: '#,##0.00' } },
    { header: 'Total', key: 'total', width: 14, style: { numFmt: '#,##0.00' } },
    { header: 'Estado', key: 'estado', width: 10 },
    { header: 'Notas', key: 'notas', width: 50 },
  ];
  hoja.getRow(1).font = { bold: true };
  hoja.addRows(filas);
  hoja.views = [{ state: 'frozen', ySplit: 1 }];
  const buf = await libro.xlsx.writeBuffer();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const hoy = new Date().toISOString().slice(0, 10);
  a.download = `facturas_${hoy}.xlsx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
