function clean(value) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/[^\x20-\x7e]/g, '?');
}
function wrap(value, width) {
  const text = clean(value);
  if (!text) return [''];
  const lines = [];
  for (let i = 0; i < text.length; i += width) lines.push(text.slice(i, i + width));
  return lines;
}
function wrapWords(value, width) {
  const words = clean(value).split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';
  for (let word of words) {
    while (word.length > width) {
      if (current) { lines.push(current); current = ''; }
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (!word) continue;
    if (!current) current = word;
    else if (current.length + 1 + word.length <= width) current += ' ' + word;
    else { lines.push(current); current = word; }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}
function fixed(value) { return Number(value || 0).toFixed(2); }
function indiaDate(value, timezone = 'Asia/Kolkata') {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return clean(value);
  return new Intl.DateTimeFormat('en-IN', { timeZone: timezone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).format(date).replace(/\b(am|pm)\b/i, match => match.toUpperCase());
}
function rupeeWords(value) {
  const small = ['Zero','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
  const tens = ['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
  const words = (n) => {
    if (n < 20) return small[n];
    if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + small[n % 10] : '');
    if (n < 1000) return small[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + words(n % 100) : '');
    for (const [size, label] of [[10000000,'Crore'],[100000,'Lakh'],[1000,'Thousand']])
      if (n >= size) return words(Math.floor(n / size)) + ' ' + label + (n % size ? ' ' + words(n % size) : '');
    return String(n);
  };
  let amount = Math.round(Math.abs(Number(value || 0)) * 100) / 100;
  let rupees = Math.floor(amount); let paise = Math.round((amount - rupees) * 100);
  if (paise === 100) { rupees++; paise = 0; }
  return 'Rupees ' + words(rupees) + (paise ? ' and ' + words(paise) + ' Paise' : '') + ' Only';
}
function paymentLabel(payments) {
  const methods = [...new Set((payments || []).map(p => clean(p.methodLabel || p.method)).filter(Boolean))];
  return methods.length > 1 ? 'Split payment' : (methods[0] || '');
}
function renderBill(job, width) {
  const p = job.payload || {};
  const rows = [];
  const pushWrap = (value) => rows.push(...wrap(value, width));
  const pushCenter = (value) => {
    const text = clean(value);
    if (text.length > width) return pushWrap(text);
    rows.push(' '.repeat(Math.floor((width - text.length) / 2)) + text);
  };
  const pair = (label, value) => {
    label = clean(label); value = clean(value);
    const filler = Math.max(1, width - label.length - value.length);
    if (label.length + filler + value.length <= width) rows.push(label + ' '.repeat(filler) + value);
    else {
      const labelWidth = Math.max(1, width - value.length - 1);
      const labelLines = wrapWords(label, labelWidth);
      rows.push(...labelLines.slice(0, -1));
      const last = labelLines.at(-1) || '';
      if (last.length + value.length + 1 <= width) {
        rows.push(last + ' '.repeat(Math.max(1, width - last.length - value.length)) + value);
      } else {
        rows.push(last, ...wrap(value, width).map(part => part.padStart(width)));
      }
    }
  };
  const chargePair = (name, rate, value) => {
    const suffix = rate == null || rate === '' ? '' : ` (${clean(rate)}%)`;
    const amount = clean(value);
    const lastWidth = Math.max(1, width - suffix.length - amount.length - 1);
    const words = clean(name || 'Service charge').split(/\s+/).filter(Boolean);
    let tailStart = words.length;
    while (tailStart > 0 && words.slice(tailStart - 1).join(' ').length <= lastWidth) tailStart--;
    const prefix = words.slice(0, tailStart).join(' ');
    const nameLines = [...(prefix ? wrapWords(prefix, lastWidth) : []), words.slice(tailStart).join(' ')];
    for (const part of nameLines.slice(0, -1)) rows.push(part);
    const last = (nameLines.at(-1) || '') + suffix;
    if (last.length + amount.length + 1 <= width) rows.push(last + ' '.repeat(Math.max(1, width - last.length - amount.length)) + amount);
    else pair((nameLines.at(-1) || '') + suffix, amount);
  };
  const taxPairs = () => {
    const groups = new Map();
    for (const item of items) {
      const rate = Number(item.tax_rate);
      const amount = Number(item.tax || 0);
      if (Number.isFinite(rate) && amount !== 0) groups.set(rate, (groups.get(rate) || 0) + amount);
    }
    const totalPaise = Math.round(Number(p.tax || 0) * 100);
    const groupPaise = [...groups.values()].reduce((sum, value) => sum + Math.round(value * 100), 0);
    if (!groups.size || groupPaise !== totalPaise) {
      if (totalPaise) pair('Tax', currency + ' ' + fixed(p.tax));
      return;
    }
    let cumulativePaise = 0, previousCgst = 0;
    for (const [rate, amount] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
      const halfRate = String(rate / 2);
      const paise = Math.round(amount * 100);
      cumulativePaise += paise;
      const cumulativeCgst = Math.round(cumulativePaise / 2);
      const cgst = cumulativeCgst - previousCgst, sgst = paise - cgst;
      pair(`CGST@${halfRate}%`, currency + ' ' + fixed(cgst / 100));
      pair(`SGST@${halfRate}%`, currency + ' ' + fixed(sgst / 100));
      previousCgst = cumulativeCgst;
    }
  };
  const currency = clean(p.currency).toUpperCase() === 'INR' || !p.currency ? 'Rs' : clean(p.currency);
  const title = clean(p.title || job.document_type).toUpperCase();
  const docType = String(job.document_type || '').toUpperCase();
  const preview = docType === 'BILL_PREVIEW';
  const canceled = title.includes('CANCEL') || docType.includes('CANCEL');
  const isNc = title.includes('NC');
  const payments = Array.isArray(p.payments) ? p.payments : [];
  pushCenter(clean(p.businessName || p.title).toUpperCase());
  if (p.outlet) pushCenter(p.outlet);
  if (p.address) pushCenter(p.address);
  if (p.phone) pushCenter('Ph: ' + p.phone);
  if (p.taxNumber) pushCenter('GSTIN: ' + p.taxNumber);
  rows.push({ rule: true }); pushCenter(canceled ? 'CANCELLED BILL' : preview ? (isNc ? 'NC BILL - PAYMENT DUE' : 'UNPAID BILL') : isNc ? 'NC BILL' : 'RECEIPT'); rows.push({ rule: true });
  if (p.businessDate) pushWrap('Business date: '+clean(p.businessDate));
  if (p.createdAt) pushWrap('Date: ' + indiaDate(p.createdAt, p.timezone));
  if (p.serviceMode === 'OPEN_BILL') pushWrap('OPEN BILL');
  else if (p.table || p.serviceMode) pushWrap(`${clean(p.serviceMode || 'Table')}: ${clean([p.tableSection, p.table].filter(Boolean).join(' ')) || '-'}`);
  if (p.order) pushWrap('Order: ' + p.order);
  if (p.reference) pushWrap('Bill No: ' + p.reference);
  if (p.waiterName) pushWrap('Attended by: ' + p.waiterName);
  if (p.covers && p.serviceMode !== 'OPEN_BILL') pushWrap('Pax: ' + p.covers);
  if (p.customerName) pushWrap('Customer: ' + p.customerName);
  if (p.customerPhone) pushWrap('Mobile: ' + p.customerPhone);
  if (p.originalReference) pushWrap('Original: ' + p.originalReference);
  if (p.reason || p.reprintReason) pushWrap('Reason: ' + (p.reason || p.reprintReason));
  rows.push({ rule: true });
  const items = Array.isArray(p.lines) ? p.lines : [];
  const quantities = items.map(item => String(item.quantity || 0));
  const rates = items.map(item => fixed(item.unitPrice ?? item.unit_price));
  const amounts = items.map(item => fixed(item.total ?? item.subtotal ?? Number(item.unitPrice ?? item.unit_price) * Number(item.quantity || 0)));
  const qtyWidth = Math.max(width >= 48 ? 4 : 3, ...quantities.map(value => value.length));
  const rateWidth = Math.max(width >= 48 ? 10 : 7, ...rates.map(value => value.length));
  const amountWidth = Math.max(width >= 48 ? 11 : 7, ...amounts.map(value => value.length));
  const itemWidth = Math.max(1, width - qtyWidth - rateWidth - amountWidth - 3);
  const widths = [itemWidth,qtyWidth,rateWidth,amountWidth];
  const cell = (value, size, align = 'left') => {
    const text = clean(value).slice(0, size);
    return align === 'right' ? text.padStart(size) : text.padEnd(size);
  };
  const tableRow = (values) => [cell(values[0],widths[0]),cell(values[1],widths[1],'right'),cell(values[2],widths[2],'right'),cell(values[3],widths[3],'right')].join(' ');
  rows.push(tableRow(['Item',width >= 48?'Qty.':'QTY','Price','Amount']), { rule: true });
  items.forEach((item, index) => {
    const nameLines = wrap(item.name || item.item_name || 'Item', widths[0]);
    rows.push(tableRow([nameLines[0],quantities[index],rates[index],amounts[index]]));
    for (const extra of nameLines.slice(1)) rows.push(tableRow([extra,'','','']));
    if (item.variant) pushWrap('   Variant: ' + item.variant);
    if (item.modifiers?.length) pushWrap('   + ' + item.modifiers.map(m => typeof m === 'string' ? m : m.name).join(', '));
  });
  const charges = Array.isArray(p.extraCharges) ? p.extraCharges : [];
  const chargeTotal = charges.reduce((sum, charge) => sum + Number(charge.amount || 0), 0);
  const subtotal = Number(p.subtotal || 0);
  const itemSubtotal = Math.max(0, subtotal - chargeTotal);
  const discount = Number(p.discount || 0);
  rows.push({ rule: true });
  pair('Total Qty: ' + items.reduce((sum, item) => sum + Number(item.quantity || 0), 0), 'Sub Total ' + currency + ' ' + fixed(itemSubtotal));
  for (const charge of charges) chargePair(charge.name, charge.rate, '+ ' + currency + ' ' + fixed(charge.amount));
  if (discount) pair('Discount', '- ' + currency + ' ' + fixed(discount));
  taxPairs();
  const rounding = Number(p.rounding || 0);
  if (rounding) pair('Round off', (rounding > 0 ? '+ ' : '- ') + currency + ' ' + fixed(Math.abs(rounding)));
  rows.push({ rule: true });
  pair('Grand Total', currency + ' ' + fixed(p.total));
  if (payments.length) for (const payment of payments) pair('Paid via ' + clean(payment.methodLabel || payment.method), currency + ' ' + fixed(payment.amount));
  for (const adjustment of Array.isArray(p.adjustments) ? p.adjustments : []) {
    const delta = Number(adjustment.delta || 0);
    if (delta) pair(delta > 0 ? 'Additional collection' : 'Refund', currency + ' ' + fixed(Math.abs(delta)));
  }
  if (Number(p.change || 0) > 0) pair('Change', currency + ' ' + fixed(p.change));
  if (p.notes) pushWrap('Notes: ' + p.notes);
  rows.push({ rule: true }); pushCenter(p.footer || 'Thank you & visit again!'); rows.push('');
  return rows.flatMap(row => row?.rule ? [row] : wrap(row, width));
}
function renderKot(job, width) {
  const p = job.payload;
  const table = clean(p.table || '-');
  const section = clean(p.tableSection);
  const rows = [clean(p.title || job.document_type), clean(p.outlet), clean(p.address), clean(p.taxNumber), { rule: true },
    'Ref: ' + clean(p.reference), 'Order: ' + clean(p.order) + '  Table: ' + table + (section ? ' · ' + section : ''), p.createdAt ? 'Date: ' + indiaDate(p.createdAt, p.timezone) : '', { rule: true }];
  if (p.businessDate) rows.push('Business date: '+clean(p.businessDate));
  if (p.waiterName) rows.push('Waiter: ' + p.waiterName);
  if (p.covers) rows.push('Pax: ' + p.covers);
  if (p.originalReference) rows.push('Original: ' + p.originalReference);
  if (p.reason || p.reprintReason) rows.push('Reason: ' + (p.reason || p.reprintReason));
  for (const item of p.lines || []) {
    rows.push(String(item.quantity) + ' x ' + item.name);
    if (item.variant) rows.push('  ' + item.variant);
    if (item.modifiers?.length) rows.push('  + ' + item.modifiers.map(m => typeof m === 'string' ? m : m.name).join(', '));
    if (item.notes) rows.push('  NOTE: ' + item.notes);
  }
  if (p.notes) rows.push('ORDER NOTE: ' + p.notes);
  rows.push({ rule: true }, 'PLEASE PREPARE');
  return rows.flatMap(row => row?.rule ? [row] : wrap(row, width));
}
function renderRows(job) {
  const width = Number(job.paper_width) === 58 ? 32 : 48;
  const type = String(job.document_type || '').toUpperCase();
  const rows = type.startsWith('BILL') ? renderBill(job, width) : renderKot(job, width);
  return job.template === 'COMPACT' ? rows.filter(row => row?.rule || (row && !row.startsWith('-'))) : rows;
}
export function renderLines(job) {
  const width = Number(job.paper_width) === 58 ? 32 : 48;
  return renderRows(job).map(row => row?.rule ? ' '.repeat(width) : row);
}
export function renderStyledLines(job) {
  const width = Number(job.paper_width) === 58 ? 32 : 48;
  const lines = renderRows(job);
  const isBill = String(job.document_type || '').toUpperCase().startsWith('BILL');
  const style = (text, index) => {
    if (typeof text !== 'string') return {};
    const content = text.trim();
    if (!isBill) {
      if (index === 0) return { bold: true, align: 'center', doubleSize: clean(content).length <= width / 2 };
      if (index < 5) return { align: 'center' };
      if (/^\d+\s+x\s+/i.test(content)) return { bold: true };
      if (/^PLEASE PREPARE$|^NON-CHARGEABLE$/i.test(content)) return { bold: true, align: 'center' };
      return {};
    }
    const dividerAt = lines.findIndex(line => line?.rule);
    if (index < dividerAt) {
      if (index === 0) return { bold: true, align: 'center', doubleSize: clean(content).length <= width / 2 };
      return { align: 'center' };
    }
    if (/^(?:CANCELLED BILL|UNPAID BILL|NC BILL - PAYMENT DUE|NC BILL|RECEIPT)$/.test(content)) {
      return { bold: true, align: 'center' };
    }
    if (/^Item\s+Qty\.\s+Price\s+Amount$/.test(content)) return { bold: true };
    if (/^Grand Total/.test(content) || /^Amount in words$/.test(content)) return { bold: true };
    if (/^Thank you(?: & visit again)?[!.]$/.test(content)) return { align: 'center' };
    return {};
  };
  return lines.map((text, index) => {
    if (text?.rule) return { text: '', rule: true };
    const attributes = style(text, index);
    return { text: attributes.align ? text.trim() : text, ...attributes };
  });
}
export function render(job) {
  const output = [0x1b, 0x40];
  for (const line of [...renderStyledLines(job), { text: '' }, { text: '' }, { text: '' }]) {
    if (line.rule) {
      const dotWidth = Number(job.paper_width) === 58 ? 384 : 576;
      const rowBytes = dotWidth / 8;
      output.push(0x1d, 0x76, 0x30, 0, rowBytes & 0xff, rowBytes >> 8, 2, 0);
      output.push(...new Array(rowBytes * 2).fill(0xff), 0x1b, 0x4a, 6);
      continue;
    }
    const align = line.align === 'center' ? 1 : line.align === 'right' ? 2 : 0;
    output.push(0x1b, 0x61, align, 0x1b, 0x45, line.bold ? 1 : 0,
      0x1d, 0x21, line.doubleSize ? 0x11 : 0x00);
    // Alignment is handled by the printer; strip renderer padding so centering
    // remains correct when bold/double-size mode is enabled.
    output.push(...Buffer.from(line.align ? line.text.trim() : line.text, 'ascii'), 0x0a);
  }
  output.push(0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x1b, 0x61, 0,
    0x1d, 0x56, 0x41, 0x03);
  return Buffer.from(output);
}
