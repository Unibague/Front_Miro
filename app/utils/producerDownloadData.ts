type GetMergedData = (params: Record<string, string | boolean>) => Promise<{
  data?: Record<string, unknown>[];
  sheets?: string[];
}>;

// Misma consulta y permisos que la vista del productor. El listado puede
// contener solo una dependencia; no sirve como fuente para la descarga.
export const fetchProducerDownloadData = async (
  getMergedData: GetMergedData,
  publishedTemplateId: string,
  email: string,
) => {
  const params = {
    pubTem_id: publishedTemplateId,
    email,
    userRole: 'Productor',
    filterByUserScope: true,
    // El servidor determina si el usuario es encargado y amplía su alcance.
    filterByUserDependency: true,
  };
  const response = await getMergedData(params);
  const sheets = [...new Set((response.sheets || []).filter(name => typeof name === 'string' && name))];
  const rowsBySheet = new Map<string, Record<string, unknown>[]>();
  if (sheets.length > 1) {
    // Consultas separadas evitan mezclar columnas de hojas con igual nombre de campo.
    for (const sheetName of sheets) {
      const sheet = await getMergedData({ ...params, sheetName });
      rowsBySheet.set(sheetName, sheet.data || []);
    }
  } else if (sheets.length === 1) {
    rowsBySheet.set(sheets[0], response.data || []);
  }
  const legacyRows = sheets.length ? [] : (response.data || []);
  return {
    totalRows: sheets.length
      ? [...rowsBySheet.values()].reduce((count, rows) => count + rows.length, 0)
      : legacyRows.length,
    rowsForSheet: (sheetName?: string): Record<string, unknown>[] => {
      if (!sheets.length) return legacyRows;
      if (sheetName) return rowsBySheet.get(sheetName) || [];
      return sheets.length === 1 ? rowsBySheet.get(sheets[0]) || [] : [];
    },
  };
};
