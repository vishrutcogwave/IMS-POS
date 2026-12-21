import { qrMatrix } from './qrCode';

export type FixedTableQr = { tableId: string; name: string; section: string; url: string };

const encoder = new TextEncoder();
const ascii = (text: string) => encoder.encode(text);
const number = (value: number) => String(Number(value.toFixed(4)));

// Render names with the browser's fonts so non-Latin table names remain readable.
function nameImage(name: string): Uint8Array {
  const canvas = document.createElement('canvas');
  canvas.width = 1728;
  canvas.height = 198;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to prepare the table names for the PDF.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = 150;
  do {
    ctx.font = `bold ${size}px Arial, sans-serif`;
    if (ctx.measureText(name).width <= canvas.width - 48) break;
    size -= 2;
  } while (size > 12);
  ctx.fillText(name, canvas.width / 2, canvas.height / 2, canvas.width - 48);
  const encoded = canvas.toDataURL('image/jpeg', 0.99).split(',')[1];
  return Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
}

// A4 portrait, one table per page. The QR modules are PDF rectangles, so they
// remain sharp at any printer resolution. The four-module quiet zone is kept.
export function buildTableQrPdf(tables: FixedTableQr[]): Blob {
  if (!tables.length) throw new Error('There are no table QRs to download.');
  const width = 595.28, height = 841.89, margin = 12, labelHeight = 66;
  const side = width - margin * 2;
  const qrBottom = height - margin - labelHeight - side;
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let length = 0;
  const append = (part: Uint8Array) => { chunks.push(part); length += part.length; };
  const write = (text: string) => append(ascii(text));
  const object = (id: number, body: () => void) => {
    offsets[id] = length;
    write(`${id} 0 obj\n`);
    body();
    write('\nendobj\n');
  };
  const stream = (dict: string, data: Uint8Array) => {
    write(`<< ${dict} /Length ${data.length} >>\nstream\n`);
    append(data);
    write('\nendstream');
  };
  write('%PDF-1.4\n');
  object(1, () => write('<< /Type /Catalog /Pages 2 0 R >>'));
  object(2, () => write(`<< /Type /Pages /Count ${tables.length} /Kids [${tables.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`));
  tables.forEach((table, index) => {
    const page = 3 + index * 3, content = page + 1, image = page + 2;
    const matrix = qrMatrix(table.url);
    const unit = side / (matrix.length + 8);
    const commands = ['0 g', `q ${number(side)} 0 0 ${labelHeight} ${margin} ${number(height - margin - labelHeight)} cm /Name Do Q`];
    for (let y = 0; y < matrix.length; y++) {
      for (let x = 0; x < matrix.length;) {
        if (!matrix[y][x]) { x++; continue; }
        const start = x;
        while (x < matrix.length && matrix[y][x]) x++;
        commands.push(`${number(margin + (start + 4) * unit)} ${number(qrBottom + (matrix.length - y + 3) * unit)} ${number((x - start) * unit)} ${number(unit)} re`);
      }
    }
    commands.push('f');
    object(page, () => write(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Name ${image} 0 R >> >> /Contents ${content} 0 R >>`));
    object(content, () => stream('', ascii(commands.join('\n'))));
    object(image, () => stream('/Type /XObject /Subtype /Image /Width 1728 /Height 198 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', nameImage(table.name)));
  });
  const xref = length;
  write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) write(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

export function downloadTableQrPdf(tables: FixedTableQr[], filename: string) {
  const url = URL.createObjectURL(buildTableQrPdf(tables));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
