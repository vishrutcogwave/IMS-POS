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
    businessName: 'PANACEA LOUNGE', outlet: 'Dining', title: 'TAX INVOICE', reference: 'B-1',
    subtotal: 100, discount: 0, tax: 5, total: 105, lines: [{ name: 'Masala Dosa', quantity: 1, unitPrice: 100, total: 100 }],
  } });
  assert.deepEqual(lines[0], { text: 'PANACEA LOUNGE', bold: true, align: 'center', doubleSize: true });
  assert.ok(lines.some(line => line.text === 'TAX INVOICE' && line.bold && line.align === 'center'));
  assert.ok(lines.some(line => line.text.includes('PARTICULARS') && line.bold));
  assert.ok(lines.some(line => line.text.startsWith('NET AMOUNT') && line.bold));
  assert.equal(renderLines({ ...job, paper_width: 58 }).every(line => line.length <= 32), true);
});
test('compact template and 58mm layout are distinct', () => {
  const standard = render(job);
  const compact = render({ ...job, template: 'COMPACT' });
  assert.ok(compact.length < standard.length);
  const narrow = render({ ...job, paper_width: 58 }).toString('ascii');
  assert.ok(narrow.includes('-'.repeat(32)));
  assert.ok(!narrow.includes('-'.repeat(48)));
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
  assert.match(positive, /NET AMOUNT.*Rs 105\.00/);
});
test('bill prints percentage service charges as named rate lines separate from item subtotal', () => {
  const text = render({ ...job, document_type: 'BILL', payload: { ...job.payload,
    subtotal: 1088.02, discount: 9.98, tax: 49.4, total: 1127.44,
    extraCharges: [{ name: 'Service charge', rate: 12, amount: 108 }],
  } }).toString('ascii');
  assert.match(text, /Items subtotal.*Rs 980\.02/);
  assert.match(text, /Service charge \(12%\).*\+ Rs 108\.00/);
  assert.match(text, /Taxable Amount.*Rs 970\.04/);
  assert.match(text, /NET AMOUNT.*Rs 1127\.44/);
});
test('receipt displays a friendly method label while keeping the payment code separate', () => {
  const text = render({ ...job, document_type: 'BILL', payload: { ...job.payload, subtotal: 100, discount: 0, tax: 5, total: 105, payments: [{ method: 'CASH', methodLabel: 'Cash', amount: 105 }] } }).toString('ascii');
  assert.match(text, /Cash\.+Rs 105\.00/);
  assert.doesNotMatch(text, /CASH\.+Rs 105\.00/);
});
test('pre-settlement bill is marked due and does not show payment details', () => {
  const text = render({ ...job, document_type: 'BILL_PREVIEW', paper_width: 80, payload: { ...job.payload, title: 'BILL PREVIEW', reference: 'B-00002', subtotal: 220, discount: 0, tax: 11, total: 231, payments: [] } }).toString('ascii');
  assert.match(text, /BILL - PAYMENT DUE/);
  assert.match(text, /Unpaid Bill/);
  assert.match(text, /231\.00/);
  assert.doesNotMatch(text, /Paid|Cash tendered|Change/);
});
test('kitchen instructions never appear on bill previews or receipts', () => {
  const text = render({ ...job, document_type: 'BILL_PREVIEW', payload: { ...job.payload, subtotal: 280, discount: 0, tax: 14, total: 294, payments: [] } }).toString('ascii');
  assert.doesNotMatch(text, /Less spicy|NOTE: Less spicy/);
});
