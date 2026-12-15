import test from 'node:test';
import assert from 'node:assert/strict';
import { render, renderLines, renderStyledLines } from './renderer.mjs';
const job = {
  document_type: 'KOT', paper_width: 80, template: 'STANDARD',
  payload: { title: 'KOT', reference: 'K-00001', outlet: 'Garden', order: 'O-00001', table: 'T2', tableSection: 'VIP Bar', createdAt: '2026-11-18T12:00:00Z',
    lines: [{ name: 'Thali', quantity: 2, variant: 'Large', modifiers: [{ name: 'Extra rice' }], notes: 'Less spicy' }] },
};
test('KOT includes immutable reference, table, quantities, options and notes', () => {
  const text = render(job).toString('ascii');
  for (const value of ['K-00001','Garden','O-00001','T2','VIP Bar','2 x Thali','Large','Extra rice','Less spicy']) assert.ok(text.includes(value));
});
test('untrusted fields cannot inject ESC/POS control commands', () => {
  const injected = render({ ...job, payload: { ...job.payload, lines: [{ name: 'Food\x1b@\x1dV', quantity: 1, notes: '\x00\x07' }] } });
  const sanitized = render({ ...job, payload: { ...job.payload, lines: [{ name: 'Food @ V', quantity: 1, notes: '  ' }] } });
  assert.deepEqual(injected, sanitized, 'payload control characters must be sanitized before the styled ESC/POS stream is built');
});
test('thermal output emphasizes identity, document heading, item labels and final amount', () => {
  const lines = renderStyledLines({ ...job, document_type: 'BILL', paper_width: 80, payload: {
    businessName: 'PANACEA LOUNGE', outlet: 'Dining', title: 'RECEIPT', reference: 'B-1',
    waiterName: 'Karthik', subtotal: 100, discount: 0, tax: 5, total: 105, lines: [{ name: 'Masala Dosa', quantity: 1, unitPrice: 100, total: 100 }],
  } });
  assert.deepEqual(lines[0], { text: 'PANACEA LOUNGE', bold: true, align: 'center', doubleSize: true });
  assert.ok(lines.some(line => line.text === 'RECEIPT' && line.bold && line.align === 'center'));
  assert.ok(lines.some(line => /^Item\s+Qty\.\s+Price\s+Amount$/.test(line.text.trim()) && line.bold));
  assert.ok(lines.some(line => line.text.startsWith('Grand Total') && line.bold));
  assert.ok(lines.some(line => line.text.includes('Attended by: Karthik')));
  assert.equal(renderLines({ ...job, paper_width: 58 }).every(line => line.length <= 32), true);
  const thermal = renderLines({ ...job, document_type: 'BILL', paper_width: 80, payload: { businessName: 'Cafe', subtotal: 100, tax: 5, total: 105, lines: [{ name: 'Dosa', quantity: 1, unitPrice: 100, total: 100 }] } });
  assert.equal(thermal.every(line => line.length <= 48), true);
  assert.ok(thermal.some(line => line.includes('Grand Total') && line.includes('105.00')));
  assert.equal(thermal.some(line => /\.{3,}/.test(line)), false, 'receipt value leaders use spacing and solid rules, not dot runs');
  assert.equal(thermal.some(line => line.includes('|')), false, 'item columns use aligned spacing rather than pipe separators');
  assert.equal(thermal.some(line => line === 'Amount in words'), false, 'receipt omits the extra amount-in-words block');
});
test('compact template and 58mm layout are distinct', () => {
  const standard = render(job);
  const compact = render({ ...job, template: 'COMPACT' });
  assert.ok(compact.length < standard.length);
  const narrow = render({ ...job, paper_width: 58 }).toString('ascii');
  assert.ok(!narrow.includes('-'.repeat(32)));
  assert.ok(!narrow.includes('='.repeat(32)));
  const narrowRules = renderStyledLines({ ...job, paper_width: 58 }).filter(line => line.rule);
  assert.ok(narrowRules.length >= 3);
  assert.ok(narrow.includes('\x1dv0'), '58mm rules use full-width raster lines, not text characters');
});
test('bill uses solid rules and keeps long service-charge amounts aligned on 58mm and 80mm', () => {
  for (const paper_width of [58, 80]) {
    const width = paper_width === 58 ? 32 : 48;
    const receipt = { ...job, document_type: 'BILL', paper_width, payload: {
      businessName: 'SAFFRON HOUSE', outlet: 'Main Dining', address: '24 Garden Road, Bengaluru',
      waiterName: 'karthi', subtotal: 92, tax: 4, total: 92,
      extraCharges: [{ name: 'Local bill flow test service charge', rate: 10, amount: 8 }],
      lines: [{ name: 'Garlic naan', quantity: 1, unitPrice: 80, total: 84 }],
    } };
    const styled = renderStyledLines(receipt);
    const textRows = styled.filter(line => !line.rule).map(line => line.text);
    assert.ok(styled.some(line => line.rule), `${paper_width}mm bill has solid divider commands`);
    assert.ok(textRows.some(line => line.includes('Attended by: karthi')));
    assert.ok(textRows.some(line => line.includes('(10%)') && line.includes('Rs 8.00')),
      `${paper_width}mm charge rate and amount stay on the same line`);
    assert.ok(textRows.join(' ').includes('Local bill flow test service charge'));
    assert.equal(textRows.every(line => line.length <= width), true);
    assert.equal(textRows.some(line => /^[-=]{5,}$/.test(line)), false);
    assert.equal(textRows.some(line => /\.{3,}/.test(line)), false);
    const output = render(receipt);
    assert.ok(output.includes(Buffer.from([0x1d, 0x76, 0x30])), 'ESC/POS uses raster rule commands');
  }
  const large = renderLines({ ...job, document_type: 'BILL', paper_width: 58, payload: {
    subtotal: 10000, tax: 0, total: 10000,
    lines: [{ name: 'Garlic naan', quantity: 1, unitPrice: 10000, total: 10000 }],
  } });
  assert.ok(large.some(line => line.includes('10000.00')), 'large item amounts expand the numeric columns without truncation');
  assert.equal(large.every(line => line.length <= 32), true);
});
test('bill renders cent-accurate totals and cancellation references', () => {
  const text = render({ ...job, document_type: 'BILL_CANCEL', payload: { ...job.payload, title: 'CANCELLED BILL', subtotal: 280, discount: 10, tax: 13.5, total: 283.5, originalReference: 'B-00001', reason: 'Guest cancellation' } }).toString('ascii');
  assert.match(text, /283\.50/); assert.match(text, /13\.50/); assert.match(text, /Original: B-00001/); assert.match(text, /Guest cancellation/);
});
test('bill prints signed round-off separately from the final total', () => {
  const positive = render({ ...job, document_type: 'BILL', payload: { ...job.payload, subtotal: 99.99, discount: 0, tax: 5, total: 105, rounding: 0.01 } }).toString('ascii');
  const negative = render({ ...job, document_type: 'BILL', payload: { ...job.payload, subtotal: 100.01, discount: 0, tax: 5, total: 105, rounding: -0.01 } }).toString('ascii');
  assert.match(positive, /Round off.*\+ Rs 0\.01/);
  assert.match(negative, /Round off.*- Rs 0\.01/);
  assert.match(positive, /Grand Total.*Rs 105\.00/);
});
test('bill prints percentage service charges as named rate lines separate from item subtotal', () => {
  const text = render({ ...job, document_type: 'BILL', payload: { ...job.payload,
    subtotal: 1088.02, discount: 9.98, tax: 49.4, total: 1127.44,
    extraCharges: [{ name: 'Service charge', rate: 12, amount: 108 }],
  } }).toString('ascii');
  assert.match(text, /Sub Total.*980\.02/);
  assert.match(text, /Service charge \(12%\).*\+ Rs 108\.00/);
  assert.match(text, /Grand Total.*Rs 1127\.44/);
});
test('receipt displays a friendly method label while keeping the payment code separate', () => {
  const text = render({ ...job, document_type: 'BILL', payload: { ...job.payload, subtotal: 100, discount: 0, tax: 5, total: 105, payments: [{ method: 'CASH', methodLabel: 'Cash', amount: 105 }] } }).toString('ascii');
  assert.match(text, /Paid via Cash\s+Rs 105\.00/);
  assert.doesNotMatch(text, /Paid via CASH\s+Rs 105\.00/);
  assert.doesNotMatch(text, /Paid\s+Rs 105\.00/);
});
test('receipt breaks line taxes into CGST and SGST for each GST rate', () => {
  const text = renderStyledLines({ ...job, document_type: 'BILL', payload: { ...job.payload, subtotal: 300, tax: 15, total: 315, lines: [
    { name: 'Food', quantity: 1, unitPrice: 200, subtotal: 200, tax: 10, tax_rate: 5, total: 210 },
    { name: 'Liquor', quantity: 1, unitPrice: 100, subtotal: 100, tax: 5, tax_rate: 10, total: 105 },
  ] } }).filter(line => !line.rule).map(line => line.text).join('\n');
  assert.match(text, /CGST@2\.5%\s+Rs 5\.00/);
  assert.match(text, /SGST@2\.5%\s+Rs 5\.00/);
  assert.match(text, /CGST@5%\s+Rs 2\.50/);
  assert.match(text, /SGST@5%\s+Rs 2\.50/);
});
test('pre-settlement bill is marked due and does not show payment details', () => {
  const text = render({ ...job, document_type: 'BILL_PREVIEW', paper_width: 80, payload: { ...job.payload, title: 'BILL PREVIEW', reference: 'B-00002', subtotal: 220, discount: 0, tax: 11, total: 231, payments: [] } }).toString('ascii');
  assert.match(text, /UNPAID BILL/);
  assert.doesNotMatch(text, /Paid via|Payment:/);
  assert.match(text, /231\.00/);
  assert.doesNotMatch(text, /Paid|Cash tendered|Change/);
});
test('kitchen instructions never appear on bill previews or receipts', () => {
  const text = render({ ...job, document_type: 'BILL_PREVIEW', payload: { ...job.payload, subtotal: 280, discount: 0, tax: 14, total: 294, payments: [] } }).toString('ascii');
  assert.doesNotMatch(text, /Less spicy|NOTE: Less spicy/);
});

test('Open Bill prints a manual sale without table or covers', () => {
  for (const paper_width of [58,80]) {
    const text = render({document_type:'BILL',paper_width,template:'STANDARD',payload:{
      title:'RECEIPT', serviceMode:'OPEN_BILL', covers:1, reference:'BILL-42',
      lines:[{name:'Event',quantity:1,unitPrice:125,total:125}],subtotal:125,total:125
    }}).toString('ascii');
    assert.match(text,/OPEN BILL/);
    assert.match(text,/Event/);
    assert.doesNotMatch(text,/Pax:|Table:/);
  }
});
