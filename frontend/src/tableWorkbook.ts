export interface TableImportRow { row: number; name: string; section: string; seats: number }

const columns = ['Table name', 'Section', 'Seats'];

export async function downloadTableWorkbook(filename = 'pos-table-layout') {
  const { Workbook } = await import('exceljs');
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('Tables');
  sheet.addRow(columns);
  sheet.getRow(1).font = { bold: true, color: { argb: 'FF493326' } };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.columns = [{ width: 22 }, { width: 24 }, { width: 12 }];
  const groups: [string, string, number][] = [
    ['VIP', 'VIP', 10], ['B', 'Bar Area', 25], ['D', 'D Section', 25], ['M', 'M Section', 15], ['NC', 'NC', 10],
  ];
  for (const [prefix, section, count] of groups) {
    for (let n = 1; n <= count; n++) sheet.addRow([`${prefix}${n}`, section, 2]);
  }
  const guide = workbook.addWorksheet('Read me');
  guide.addRows([
    ['Table layout upload'],
    ['The Tables sheet is the import sheet. Its row order controls section order and table order.'],
    ['Edit table names, sections, or seat counts in the Tables sheet, then upload the workbook.'],
    ['Existing names are retained and reordered. Existing seat counts are kept; new tables use the Seats value.'],
    ['The prefilled layout is VIP1–VIP10, B1–B25, D1–D25, M1–M15, and NC1–NC10.'],
  ]);
  guide.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF493326' } };
  guide.getColumn(1).width = 110;
  const bytes = await workbook.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = document.createElement('a'); link.href = url; link.download = `${filename}.xlsx`; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function readTableWorkbook(file: File): Promise<TableImportRow[]> {
  if (!/\.xlsx$/i.test(file.name) || file.size > 2 * 1024 * 1024) throw new Error('Choose an .xlsx workbook no larger than 2 MB.');
  const { Workbook } = await import('exceljs');
  const workbook = new Workbook();
  try { await workbook.xlsx.load(await file.arrayBuffer()); }
  catch { throw new Error('This workbook could not be read. Save it as an .xlsx file and try again.'); }
  const sheet = workbook.getWorksheet('Tables');
  if (!sheet || sheet.getCell(1, 1).text.trim() !== columns[0] || sheet.getCell(1, 2).text.trim() !== columns[1] || sheet.getCell(1, 3).text.trim() !== columns[2] || sheet.columnCount > columns.length) {
    throw new Error('The workbook columns do not match the table template. Download a fresh template and keep the headings in order.');
  }
  if (sheet.rowCount > 501) throw new Error('Import up to 500 tables per workbook.');
  const rows: TableImportRow[] = [];
  for (let n = 2; n <= sheet.rowCount; n++) {
    const values = [1, 2, 3].map(column => {
      const value = sheet.getCell(n, column).value;
      if (value == null) return '';
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
      throw new Error(`Row ${n}: use plain values, not formulas, links, or dates.`);
    });
    if (values.every(value => !value)) continue;
    const [name, section, seatsText] = values;
    if (!/^\d{1,3}$/.test(seatsText)) throw new Error(`Row ${n}: Seats must be a whole number from 1 to 100.`);
    const seats = Number(seatsText);
    if (seats < 1 || seats > 100) throw new Error(`Row ${n}: Seats must be a whole number from 1 to 100.`);
    rows.push({ row: n, name, section, seats });
  }
  if (!rows.length) throw new Error('The Tables sheet has no table rows.');
  return rows;
}
