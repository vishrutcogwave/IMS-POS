import { useState } from 'react';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { api, ApiError } from './api';
import { downloadTableWorkbook, readTableWorkbook, type TableImportRow } from './tableWorkbook';
import type { TableImportPreview } from './types';
import { Button, Field, Modal, PaginatedRows, useAction } from './ui';

export function TableWorkbookActions({ outletId, onSaved }: { outletId: string; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [rows, setRows] = useState<TableImportRow[]>([]);
  const [preview, setPreview] = useState<TableImportPreview>();
  const action = useAction();
  const fieldError = (field: string) => action.error instanceof ApiError ? action.error.fieldErrors[field] : undefined;
  return <>
    <Button className="secondary" onClick={() => { setOpen(true); setFile(undefined); setRows([]); setPreview(undefined); action.clear(); }}>
      <FileSpreadsheet size={16} />Bulk table upload
    </Button>
    {open && <Modal title="Upload table layout" wide onClose={() => setOpen(false)} noClose={action.busy}>
      <p>Download the prefilled Excel layout, edit it if needed, then upload it here. The order of rows in the Tables sheet controls section order and table order.</p>
      <div className="toolbar"><Button className="secondary" busy={action.busy} onClick={() => void action.run(() => downloadTableWorkbook(`table-layout-${outletId}`))}>
        <Download size={16} />Download Excel layout
      </Button></div>
      <Field label="Table workbook" hint=".xlsx · up to 500 table rows · 2 MB maximum">
        <input type="file" accept=".xlsx" disabled={action.busy} onChange={event => { setFile(event.target.files?.[0]); setRows([]); setPreview(undefined); action.clear(); }} />
      </Field>
      <Button className="secondary" busy={action.busy} disabled={!file} onClick={() => {
        if (!file) return;
        void action.run(async () => {
          const parsed = await readTableWorkbook(file);
          setRows(parsed);
          setPreview(await api.previewTableImport(outletId, parsed.map(({ name, section, seats }) => ({ name, section, seats }))));
        });
      }}><Upload size={16} />Validate &amp; preview</Button>
      {preview && <>
        <div className="section-divider" /><h3>Import preview</h3>
        <p>{preview.total} rows · {preview.create} new tables · {preview.existing} existing tables to keep and reorder</p>
        <p className="small-text muted">Existing table names keep their current seat counts. New tables use the Seats value in Excel. No table is removed by this import.</p>
        <div className="table-scroll"><table className="data-table"><thead><tr><th>Excel row</th><th>Table</th><th>Section</th><th>Seats</th><th>Result</th></tr></thead><tbody>
          <PaginatedRows rows={preview.rows} columns={5} renderRow={row => <tr key={row.row}><td>{row.row}</td><td><strong>{row.name}</strong></td><td>{row.section}</td><td>{row.seats}</td><td>{row.status === 'CREATE' ? 'New table' : 'Exists · keep and reorder'}</td></tr>} />
        </tbody></table></div>
        {!!preview.issues.length && <div className="notice error" role="alert"><div><strong>Fix these workbook issues before importing</strong><ul>{preview.issues.map((issue, i) => <li key={i}>Row {issue.row} · {issue.name}: {issue.message}</li>)}</ul></div></div>}
        <div className="modal-actions"><Button busy={action.busy} disabled={!!preview.issues.length || !rows.length} onClick={() => void action.run(async () => {
          await api.confirmTableImport(outletId, rows.map(({ name, section, seats }) => ({ name, section, seats })));
          await onSaved(); setOpen(false); setPreview(undefined); setFile(undefined); setRows([]);
        }, 'Table layout imported successfully.')}>Import tables</Button></div>
      </>}
      {action.feedback}
      {fieldError('outletId') && <p className="field-error">{fieldError('outletId')}</p>}
    </Modal>}
  </>;
}
