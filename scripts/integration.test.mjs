import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
const root = new URL('../', import.meta.url);
const env = { ...process.env };
for (const line of (await fs.readFile(new URL('.env', root), 'utf8')).split(/\r?\n/)) {
  const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (match && env[match[1]] === undefined) env[match[1]] = match[2];
}
const base = env.TEST_API_URL || 'http://localhost:8080/api';
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw new Error('Integration tests only run against a local server.');
const databaseUrl = new URL(env.DB_URL.replace(/^jdbc:/, ''));
if (!['localhost', '127.0.0.1', '[::1]'].includes(databaseUrl.hostname)) {
  throw new Error('Integration tests only run against local PostgreSQL.');
}
const suffix = crypto.randomBytes(4).toString('hex');
const password = crypto.randomBytes(20).toString('hex');
async function request(session, endpoint, body, method, headers = {}) {
  const response = await fetch(base + endpoint, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', ...(session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {}), 'Idempotency-Key': crypto.randomUUID(), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, headers: response.headers };
}
async function ok(session, endpoint, body, method, headers) {
  const r = await request(session, endpoint, body, method, headers);
  assert.ok(r.status >= 200 && r.status < 300, `${method || (body ? 'POST' : 'GET')} ${endpoint}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
async function login(tenantSlug, email, pw = env.DEMO_PASSWORD) {
  const result = await request(null, '/auth/login', { tenantSlug, email, password: pw });
  assert.equal(result.status, 200, `Login failed for ${tenantSlug}: ${JSON.stringify(result.data)}`);
  const cookieHeader = result.headers.get('set-cookie');
  assert.match(cookieHeader, /HttpOnly/i);
  assert.match(cookieHeader, /SameSite=Strict/i);
  return { cookie: result.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), csrf: result.data.csrfToken, data: result.data };
}
function denied(result, statuses = [403, 404]) { assert.ok(statuses.includes(result.status), `Expected denial, got ${result.status}: ${JSON.stringify(result.data)}`); }

test('Real PostgreSQL tenant isolation and restaurant lifecycle', async t => {
  const testStore = { businessName: 'Local QA ' + suffix, slug: 'lifecycle-' + suffix, name: 'QA Owner',
    email: 'qa-owner-' + suffix + '@example.test', password };
  await ok(null, '/auth/onboard', testStore, 'POST', { 'X-Onboarding-Key': env.APP_ONBOARDING_KEY });
  const a = await login(testStore.slug, testStore.email, password);
  const b = await login('coastal', 'owner@coastal.test');
  let outlet, secondOutlet, categoryA, categoryB, itemA, itemB, kitchen, drinks, receipt, secondReceipt, table, order, cashier, printUser;
  await t.test('KDS feature stays disabled by default and can be enabled for the test tenant', async () => {
    const defaultOutletId = a.data.outlets[0].id;
    assert.equal((await request(a, `/kots?outletId=${defaultOutletId}`)).status, 403,
      'new restaurants must not receive KDS unless the platform enables it');
    assert.equal((await request(a, `/inventory?branchId=${a.data.outlets[0].branch_id}`)).status, 403,
      'new restaurants must not receive inventory unless the platform enables it');
    const featureDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
    await featureDb.connect();
    try {
      await featureDb.query('update tenants set kds_enabled=true where id=$1', [a.data.tenant.id]);
    } finally { await featureDb.end(); }
    assert.equal((await request(a, `/kots?outletId=${defaultOutletId}`)).status, 200,
      'KDS endpoints should become available after enabling the restaurant feature');
  });
  await t.test('sessions require authentication, CSRF and correct origin', async () => {
    assert.equal((await request(null, '/auth/me')).status, 401);
    denied(await request(a, '/auth/profile', { name: 'Must not change' }, 'PATCH', { 'X-CSRF-Token': '' }), [403]);
    denied(await request(a, '/auth/profile', { name: 'Must not change' }, 'PATCH', { Origin: 'https://untrusted.invalid' }), [403]);
    assert.notEqual(a.data.tenant.id, b.data.tenant.id);
    assert.ok(a.data.outlets.every(x => !b.data.outlets.some(y => y.id === x.id)));
  });
  await t.test('staff sessions roll forward with activity and expire after 12 idle hours', async () => {
    const rolling = await login(testStore.slug, testStore.email, password);
    const rawToken = rolling.cookie.match(/hearth_session=([^;]+)/)?.[1];
    assert.ok(rawToken);
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const db = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
    await db.connect();
    try {
      await db.query('begin');
      await db.query("select set_config('app.tenant_id',$1,true)", [a.data.tenant.id]);
      await db.query("update auth_sessions set created_at=now()-interval '13 hours', expires_at=now()+interval '1 minute' where tenant_id=$1 and token_hash=$2", [a.data.tenant.id, tokenHash]);
      await db.query('commit');
    } finally { await db.end(); }
    const backgroundRequest = await request(rolling, '/auth/me');
    assert.equal(backgroundRequest.status, 200, 'a session older than 12 hours remains valid until its idle expiry');
    assert.equal(backgroundRequest.headers.get('set-cookie'), null, 'background API requests do not refresh the browser cookie');
    const active = await request(rolling, '/auth/me', undefined, undefined, { 'X-User-Activity': 'true' });
    assert.equal(active.status, 200, 'a session older than 12 hours must remain valid while the user is active');
    assert.match(active.headers.get('set-cookie') || '', /Max-Age=43200/i, 'user activity refreshes the 12-hour browser cookie');
    const verify = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
    await verify.connect();
    try {
      await verify.query('begin');
      await verify.query("select set_config('app.tenant_id',$1,true)", [a.data.tenant.id]);
      const renewed = await verify.query("select expires_at>now()+interval '11 hours 59 minutes' as active_window from auth_sessions where tenant_id=$1 and token_hash=$2", [a.data.tenant.id, tokenHash]);
      assert.equal(renewed.rows[0]?.active_window, true, 'server-side expiry rolls forward after valid activity');
      await verify.query("update auth_sessions set expires_at=now()-interval '1 second' where tenant_id=$1 and token_hash=$2", [a.data.tenant.id, tokenHash]);
      await verify.query('commit');
    } finally { await verify.end(); }
    assert.equal((await request(rolling, '/auth/me')).status, 401, 'a session expires after 12 hours without activity');
  });
  await t.test('controlled onboarding, profile and password rotation revoke old sessions', async () => {
    const body = { businessName: `Onboarding ${suffix}`, slug: `verify-${suffix}`, name: 'New owner', email: `owner-${suffix}@example.test`, password };
    denied(await request(null, '/auth/onboard', body, 'POST', { 'X-Onboarding-Key': 'wrong-key' }), [403]);
    await ok(null, '/auth/onboard', body, 'POST', { 'X-Onboarding-Key': env.APP_ONBOARDING_KEY });
    const fresh = await login(body.slug, body.email, password);
    assert.equal(fresh.data.outlets.length, 1);
    await ok(fresh, '/auth/profile', { name: 'Updated owner' }, 'PATCH');
    assert.equal((await ok(fresh, '/auth/me')).user.name, 'Updated owner');
    const newPassword = crypto.randomBytes(20).toString('hex');
    await ok(fresh, '/auth/password', { currentPassword: password, newPassword });
    assert.equal((await request(fresh, '/auth/me')).status, 401);
    const changed = await login(body.slug, body.email, newPassword);
    assert.equal(changed.data.user.name, 'Updated owner');
    await ok(changed, '/auth/logout', {});
  });
  await t.test('RLS hides other tenant rows even when SQL omits tenant filter', async () => {
    const url = databaseUrl;
    const db = new pg.Client({ host: url.hostname, port: Number(url.port || 5432), database: url.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
    await db.connect();
    try {
      const role = (await db.query('select rolsuper,rolbypassrls from pg_roles where rolname=current_user')).rows[0];
      assert.equal(role.rolsuper, false); assert.equal(role.rolbypassrls, false);
      assert.equal(Number((await db.query('select count(*) as n from outlets')).rows[0].n), 0);
      await db.query('begin');
      await db.query("select set_config('app.tenant_id',$1,true)", [a.data.tenant.id]);
      const rows = (await db.query('select distinct tenant_id from outlets')).rows;
      assert.deepEqual(rows.map(x => x.tenant_id), [a.data.tenant.id]);
      assert.equal((await db.query('select id from outlets where id=$1', [b.data.outlets[0].id])).rowCount, 0);
      await db.query('rollback');
    } finally { await db.end(); }
  });
  await t.test('create isolated restaurant setup with per-outlet menu and printers', async () => {
    const branch = await ok(a, '/settings/branches', { name: `Verification ${suffix}`, address: 'Local automated verification' });
    const renamed = await ok(a, '/settings/branches/' + branch.id, { name: 'Updated ' + suffix, address: 'Updated address' }, 'PUT');
    assert.equal(renamed.address, 'Updated address');
    denied(await request(b, '/settings/branches/' + branch.id, { name: 'Wrong property', address: '' }, 'PUT'));
    const config = { branchId: branch.id, name: `Dining ${suffix}`, serviceModes: ['DINE_IN','TAKEAWAY'], paymentMethods: ['CASH','CARD','UPI'], currency: 'INR', timezone: 'Asia/Kolkata' };
    outlet = await ok(a, '/settings/outlets', config);
    secondOutlet = await ok(a, '/settings/outlets', { ...config, name: `Restricted ${suffix}` });
    const emailSettingsPath = `/settings/branches/${branch.id}/day-end-email`;
    const emailSettings = await ok(a, emailSettingsPath, {
      recipients: [`day-end-${suffix}@example.test`], scheduled: false, startTime: '21:00', endTime: '13:00',
    }, 'PUT');
    assert.equal(emailSettings.start_time.slice(0, 5), '21:00');
    assert.equal(emailSettings.end_time.slice(0, 5), '13:00');
    const savedEmailSettings = await ok(a, '/settings');
    assert.equal(savedEmailSettings.dayEndEmailSettings.find(row => row.branch_id === branch.id).start_time.slice(0, 5), '21:00');
    assert.equal(savedEmailSettings.dayEndEmailSettings.find(row => row.branch_id === branch.id).end_time.slice(0, 5), '13:00');
    const equalEmailTimes = await request(a, emailSettingsPath, {
      recipients: [`day-end-${suffix}@example.test`], scheduled: true, startTime: '13:00', endTime: '13:00',
    }, 'PUT');
    assert.equal(equalEmailTimes.status, 422, 'automatic email window cannot have identical start and end times');
    const group = await ok(a, '/settings/groups', { outletId: outlet.id, name: 'Food' });
    const barGroup = await ok(a, '/settings/groups', { outletId: outlet.id, name: 'Bar' });
    await ok(a, '/settings/groups', { outletId: outlet.id, name: 'Juice' });
    denied(await request(b, '/settings/groups', { outletId: outlet.id, name: 'Wrong property' }));
    denied(await request(a, '/settings/categories', { outletId: secondOutlet.id, groupId: group.id, name:'Wrong outlet', department:'Kitchen', sortOrder:0 }), [404]);
    categoryA = await ok(a, '/settings/categories', { outletId: outlet.id, groupId: group.id, name: 'Main kitchen', department: 'Hot kitchen', sortOrder: 1 });
    assert.equal(categoryA.group_id, group.id);
    categoryB = await ok(a, '/settings/categories', { outletId: outlet.id, groupId: barGroup.id, name: 'Beverages', department: 'Drinks', sortOrder: 2 });
    const item = { outletId: outlet.id, categoryId: categoryA.id, name: 'Test thali', description: '', price: 100, taxRate: 5, available: true, variants: [{ name: 'Large', price: 150 }], modifiers: [{ name: 'Extra rice', price: 20 }] };
    itemA = await ok(a, '/settings/items', item);
    assert.equal('vegetarian' in itemA, false);
    const updatedItem = await ok(a, '/settings/items/' + itemA.id, { ...item, vegetarian: true }, 'PUT');
    assert.equal('vegetarian' in updatedItem, false);
    assert.equal(updatedItem.available, true);
    const savedMenu = await ok(a, '/catalog?outletId=' + outlet.id);
    assert.ok(savedMenu.items.every(row => !('vegetarian' in row)));
    itemB = await ok(a, '/settings/items', { ...item, categoryId: categoryB.id, name: 'Test lassi', price: 80, variants: [], modifiers: [] });
    const billCharge = await ok(a, '/settings/bill-charges', { outletId: outlet.id, name: `Service charge ${suffix}`, rate: 5, active: true });
    const billCharges = await ok(a, `/settings/bill-charges?outletId=${outlet.id}`);
    assert.ok(billCharges.some(row => row.id === billCharge.id && row.active === true), 'authorized outlet charge list should load inside tenant scope');
    const updatedBillCharge = await ok(a, `/settings/bill-charges/${billCharge.id}`, { outletId: outlet.id, name: `Service charge ${suffix}`, rate: 7.5, active: true }, 'PUT');
    assert.equal(Number(updatedBillCharge.rate), 7.5);
    const deletedBillCharge = await ok(a, `/settings/bill-charges/${billCharge.id}?outletId=${outlet.id}`, {}, 'DELETE');
    assert.equal(deletedBillCharge.status, 'DELETED');
    assert.deepEqual(await ok(a, `/settings/bill-charges?outletId=${outlet.id}`), []);
    table = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'T1', section: 'Dining', seats: 4 });
    const printer = { outletId: outlet.id, name: 'Kitchen', deviceKey: 'test-kitchen', documentType: 'KOT', paperWidth: 80, copies: 1, enabled: true, isFallback: false, isReceipt: false, template: 'STANDARD' };
    kitchen = await ok(a, '/settings/printers', printer);
    drinks = await ok(a, '/settings/printers', { ...printer, name: 'Drinks', deviceKey: 'test-drinks' });
    receipt = await ok(a, '/settings/printers', { ...printer, name: 'Receipt', deviceKey: 'test-receipt', documentType: 'BILL', isReceipt: true });
    secondReceipt = await ok(a, '/settings/printers', { ...printer, name: 'Second receipt', deviceKey: 'test-receipt-alt', documentType: 'BILL', isReceipt: true });
    await ok(a, '/settings/users', { name: 'Verification cashier', email: `cashier-${suffix}@saffron.test`, password, role: 'CASHIER', outletIds: [outlet.id] });
    cashier = await login(testStore.slug, `cashier-${suffix}@saffron.test`, password);
    await ok(a, '/settings/users', { name: 'Verification print agent', email: `printer-${suffix}@saffron.test`, password, role: 'KITCHEN', outletIds: [outlet.id] });
    printUser = await login(testStore.slug, `printer-${suffix}@saffron.test`, password);
  });
  await t.test('customer page WhatsApp link saves securely and stays outlet scoped', async () => {
    const path = `/settings/customer-page?outletId=${outlet.id}`;
    const initial = await ok(a, path);
    assert.equal(initial.whatsappUrl, '');
    const saved = await ok(a, path, {
      instagramUrl: '', facebookUrl: '', whatsappUrl: 'https://wa.me/917760567070',
    }, 'PUT');
    assert.equal(saved.whatsappUrl, 'https://wa.me/917760567070');
    assert.equal((await ok(a, path)).whatsappUrl, 'https://wa.me/917760567070');
    const invalid = await request(a, path, {
      instagramUrl: '', facebookUrl: '', whatsappUrl: 'https://wa.me.attacker.invalid/917760567070',
    }, 'PUT');
    assert.equal(invalid.status, 422, 'WhatsApp links must use an approved HTTPS WhatsApp host');
    denied(await request(b, path), [403, 404]);
  });
  await t.test('table workbook import previews duplicates, preserves existing tables, and stores workbook order', async () => {
    const rows = [
      { name: 'B1', section: 'Bar Area', seats: 4 },
      { name: 'VIP1', section: 'VIP', seats: 2 },
      { name: 'VIP2', section: 'VIP', seats: 2 },
    ];
    denied(await request(b, '/settings/tables/import/preview', { outletId: secondOutlet.id, rows }));
    const preview = await ok(a, '/settings/tables/import/preview', { outletId: secondOutlet.id, rows });
    assert.equal(preview.total, 3);
    assert.equal(preview.create, 3);
    assert.equal(preview.existing, 0);
    assert.deepEqual(preview.issues, []);
    const imported = await ok(a, '/settings/tables/import/confirm', { outletId: secondOutlet.id, rows });
    assert.deepEqual(imported, { created: 3, existing: 0, total: 3 });
    const retry = await ok(a, '/settings/tables/import/confirm', { outletId: secondOutlet.id, rows });
    assert.deepEqual(retry, { created: 0, existing: 3, total: 3 });
    const catalog = await ok(a, `/catalog?outletId=${secondOutlet.id}`);
    assert.deepEqual(catalog.tables.map(table => table.name), ['B1', 'VIP1', 'VIP2']);
    assert.deepEqual(catalog.tables.map(table => table.section), ['Bar Area', 'VIP', 'VIP']);
    const duplicateRows = [...rows, { name: 'B1', section: 'Bar Area', seats: 4 }];
    const duplicatePreview = await ok(a, '/settings/tables/import/preview', { outletId: secondOutlet.id, rows: duplicateRows });
    assert.equal(duplicatePreview.issues.length, 1);
    assert.match(duplicatePreview.issues[0].message, /more than once/);
    assert.equal((await request(a, '/settings/tables/import/confirm', { outletId: secondOutlet.id, rows: duplicateRows })).status, 422);
    const afterConflict = await ok(a, `/catalog?outletId=${secondOutlet.id}`);
    assert.equal(afterConflict.tables.length, 3, 'invalid import must not add or remove any table');
  });
  await t.test('inventory purchase, partial receipt, supplier return and consumption reconcile stock', async () => {
    const branchId = outlet.branch_id;
    const featureDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
    await featureDb.connect();
    try { await featureDb.query('update tenants set inventory_enabled=true where id=$1', [a.data.tenant.id]); }
    finally { await featureDb.end(); }

    const ingredient = await ok(a, '/inventory/items', { name: `QA ingredient ${suffix}`, baseUnit: 'piece', active: true });
    const renamedIngredient = await ok(a, `/inventory/items/${ingredient.id}`, { name: `QA ingredient ${suffix} updated`, baseUnit: 'piece', active: true }, 'PUT');
    assert.equal(renamedIngredient.name, `QA ingredient ${suffix} updated`);
    const opening = await ok(a, '/inventory/opening-stock/import', { branchId, rows: [{ name: `QA dry stock ${suffix}`, baseUnit: 'pack', quantity: 6, unitCost: 4 }] });
    assert.equal(opening.imported, 1);
    const stockAfterImport = await ok(a, `/inventory?branchId=${branchId}`);
    const dryStock = stockAfterImport.items.find(row => row.name === `QA dry stock ${suffix}`);
    assert.equal(Number(dryStock?.stock), 6);
    const damaged = await ok(a, '/inventory/adjustments', { branchId, inventoryItemId: dryStock.id, quantity: 1, direction: 'DECREASE', movementType: 'DAMAGE', reason: 'Automated test damage correction' });
    assert.equal(Number(damaged.stock), 5);

    const supplier = await ok(a, `/inventory/suppliers?branchId=${branchId}`, { name: `QA supplier ${suffix}`, contactName: 'Test contact', phone: '1234567890', email: `supplier-${suffix}@example.test`, taxNumber: '', notes: '', active: true }, 'POST');
    const updatedSupplier = await ok(a, `/inventory/suppliers/${supplier.id}?branchId=${branchId}`, { name: `QA supplier ${suffix} updated`, contactName: 'Test contact', phone: '1234567890', email: `supplier-${suffix}@example.test`, taxNumber: '', notes: 'Updated by integration test', active: true }, 'PUT');
    assert.equal(updatedSupplier.id, supplier.id);

    const purchase = await ok(a, '/inventory/purchases', { branchId, supplierId: supplier.id, notes: 'Initial draft', lines: [{ inventoryItemId: ingredient.id, quantity: 5, unitCost: 10 }] });
    assert.equal(purchase.status, 'DRAFT');
    await ok(a, `/inventory/purchases/${purchase.id}`, { supplierId: supplier.id, notes: 'Edited draft', lines: [{ inventoryItemId: ingredient.id, quantity: 6, unitCost: 12 }] }, 'PUT');
    const draft = (await ok(a, `/inventory/purchases?branchId=${branchId}`)).orders.find(row => row.id === purchase.id);
    assert.equal(draft.notes, 'Edited draft');
    assert.equal(Number(draft.lines[0].ordered), 6);
    const approved = await ok(a, `/inventory/purchases/${purchase.id}/approve`, {});
    assert.equal(approved.status, 'APPROVED');
    assert.equal((await request(a, `/inventory/purchases/${purchase.id}`, { supplierId: supplier.id, notes: 'Must remain locked', lines: [{ inventoryItemId: ingredient.id, quantity: 8, unitCost: 12 }] }, 'PUT')).status, 409,
      'approved purchase lines must not be editable');

    const purchaseLineId = draft.lines[0].id;
    assert.equal((await request(a, `/inventory/purchases/${purchase.id}/receive`, { lines: [{ purchaseLineId, quantity: 7 }], reference: 'OVER-RECEIVE', notes: '' })).status, 422,
      'receipts must not exceed the pending quantity');
    const receipt = await ok(a, `/inventory/purchases/${purchase.id}/receive`, { lines: [{ purchaseLineId, quantity: 4 }], reference: 'QA-DELIVERY', notes: 'Partial delivery' });
    assert.equal(receipt.status, 'PARTIAL');
    let stock = await ok(a, `/inventory?branchId=${branchId}`);
    assert.equal(Number(stock.items.find(row => row.id === ingredient.id)?.stock), 4);
    let receivedOrder = (await ok(a, `/inventory/purchases?branchId=${branchId}`)).orders.find(row => row.id === purchase.id);
    assert.equal(Number(receivedOrder.lines[0].received), 4);
    assert.equal(Number(receivedOrder.lines[0].ordered) - Number(receivedOrder.lines[0].received), 2);

    const returned = await ok(a, `/inventory/purchases/${purchase.id}/returns`, { lines: [{ purchaseLineId, quantity: 1 }], reference: 'QA-RETURN', notes: 'One damaged piece' });
    assert.equal(returned.status, 'RETURNED');
    stock = await ok(a, `/inventory?branchId=${branchId}`);
    assert.equal(Number(stock.items.find(row => row.id === ingredient.id)?.stock), 3);
    receivedOrder = (await ok(a, `/inventory/purchases?branchId=${branchId}`)).orders.find(row => row.id === purchase.id);
    assert.equal(Number(receivedOrder.lines[0].returned), 1);
    assert.equal(Number(receivedOrder.lines[0].returnable), 3);
    assert.equal((await request(a, `/inventory/purchases/${purchase.id}/returns`, { lines: [{ purchaseLineId, quantity: 4 }], reference: 'TOO-MANY', notes: '' })).status, 422,
      'supplier returns must not exceed delivered stock');

    await ok(a, '/inventory/recipes', { outletId: outlet.id, menuItemId: itemA.id, active: true, lines: [{ inventoryItemId: ingredient.id, quantity: 1 }] }, 'PUT');
    const consumption = await ok(a, '/inventory/consumptions', { outletId: outlet.id, menuItemId: itemA.id, menuQuantity: 2, note: 'Automated inventory flow' });
    assert.equal(consumption.status, 'POSTED');
    stock = await ok(a, `/inventory?branchId=${branchId}`);
    assert.equal(Number(stock.items.find(row => row.id === ingredient.id)?.stock), 1);
    const editedConsumption = await ok(a, `/inventory/consumptions/${consumption.id}`, { menuQuantity: 1, reason: 'Corrected test quantity', note: 'Corrected by test' }, 'PUT');
    assert.equal(editedConsumption.status, 'POSTED');
    stock = await ok(a, `/inventory?branchId=${branchId}`);
    assert.equal(Number(stock.items.find(row => row.id === ingredient.id)?.stock), 2);
    const undoneConsumption = await ok(a, `/inventory/consumptions/${consumption.id}/undo`, { reason: 'Restore stock after automated test' });
    assert.equal(undoneConsumption.status, 'REVERSED');
    stock = await ok(a, `/inventory?branchId=${branchId}`);
    assert.equal(Number(stock.items.find(row => row.id === ingredient.id)?.stock), 3);

    const consumptionRows = await ok(a, `/inventory/consumptions?branchId=${branchId}`);
    assert.ok(consumptionRows.rows.some(row => row.id === consumption.id && row.status === 'REVERSED' && row.menu_quantity === 1));
    const movementRows = await ok(a, `/inventory/movements?branchId=${branchId}`);
    assert.ok(movementRows.rows.some(row => row.movement_type === 'OPENING'));
    assert.ok(movementRows.rows.some(row => row.movement_type === 'DAMAGE'));
    assert.ok(movementRows.rows.some(row => row.movement_type === 'RECEIPT'));
    assert.ok(movementRows.rows.some(row => row.movement_type === 'PURCHASE_RETURN'));
    assert.ok(movementRows.rows.some(row => row.movement_type === 'CONSUMPTION'));
    assert.ok(movementRows.rows.some(row => row.reference_type === 'CONSUMPTION_EDIT'));
    assert.ok(movementRows.rows.some(row => row.reference_type === 'CONSUMPTION_REVERSAL'));

    const deletedSupplier = await ok(a, `/inventory/suppliers/${supplier.id}?branchId=${branchId}`, {}, 'DELETE');
    assert.equal(deletedSupplier.status, 'DEACTIVATED', 'supplier purchase history should be retained');
    assert.equal((await ok(a, `/inventory/suppliers?branchId=${branchId}`)).suppliers.find(row => row.id === supplier.id).active, false);
  });
  await t.test('reject tenant, outlet, role and parent-ID tampering', async () => {
    denied(await request(b, `/catalog?outletId=${outlet.id}`));
    denied(await request(cashier, `/catalog?outletId=${secondOutlet.id}`));
    denied(await request(cashier, '/settings/branches', { name: 'Unauthorized', address: '' }), [403]);
    denied(await request(cashier, '/settings/users', { name: 'Escalation', email: 'nobody@example.test', password, role: 'OWNER', outletIds: [outlet.id] }), [403]);
    denied(await request(b, `/settings/printers/${kitchen.id}`, { outletId: b.data.outlets[0].id, name: 'Tampered', deviceKey: 'x', documentType: 'KOT', paperWidth: 80, copies: 1, enabled: true, isFallback: false, isReceipt: false, template: 'STANDARD' }, 'PUT'));
    denied(await request(a, '/settings/items', { outletId: outlet.id, categoryId: b.data.outlets[0].id, name: 'Bad parent', price: 100, taxRate: 5, available: true, variants: [], modifiers: [] }), [400,403,404,422]);
  });
  await t.test('owner provisions branch logins and controls each account capability', async () => {
    const branch = await ok(a, '/settings/branches', { name: 'Separate branch ' + suffix, address: '' });
    const otherBranch = await ok(a, '/settings/outlets', { branchId: branch.id, name: 'Separate outlet ' + suffix,
      serviceModes: ['TAKEAWAY'], paymentMethods: ['CASH'], currency: 'INR', timezone: 'Asia/Kolkata' });
    const email = 'branch-manager-' + suffix + '@saffron.test';
    const profile = { name: 'Branch manager test', email, role: 'MANAGER', outletIds: [outlet.id] };
    const create = { ...profile, password, permissions: ['DASHBOARD', 'ORDER'] };
    assert.equal((await request(a, '/settings/users', { ...create, outletIds: [outlet.id, otherBranch.id] })).status, 422);
    assert.equal((await request(a, '/settings/users', { ...create, role: 'WAITER', permissions: ['NOT_A_PERMISSION'] })).status, 422);
    const crossRoleEmail = 'custom-waiter-' + suffix + '@saffron.test';
    const customWaiter = await ok(a, '/settings/users', { ...profile, email: crossRoleEmail, role: 'WAITER', password,
      permissions: ['BILL', 'INVENTORY', 'PURCHASE_APPROVE', 'REPRINT_BILL'] });
    const crossRole = await login(testStore.slug, crossRoleEmail, password);
    assert.ok(crossRole.data.user.permissions.includes('BILL'));
    assert.ok(crossRole.data.user.permissions.includes('INVENTORY'));
    assert.ok(crossRole.data.user.permissions.includes('PURCHASE_APPROVE'));
    assert.ok(crossRole.data.user.permissions.includes('REPRINT_BILL'));
    assert.equal(crossRole.data.user.permissions.includes('ORDER'), false);
    assert.equal((await request(crossRole, '/orders?outletId=' + outlet.id)).status, 403);
    // Area access is independent of the login's role and individual action grants.
    const stockBranch=outlet.branch_id;
    const stockUrl='/inventory?branchId='+stockBranch;
    const todayBar=new Date(Date.now()+19800000).toISOString().slice(0,10);
    const barUrl='/inventory/bar?branchId='+stockBranch+'&from='+todayBar+'&to='+todayBar;
    const barRow={name:'QA 750 '+suffix,baseUnit:'bottle',quantity:2,bottleMl:750,minimumBottles:1,unitCost:300};
    const upload={area:'MAIN_BAR',branchId:stockBranch,rows:[barRow]};
    const kitchenStock=await ok(crossRole,stockUrl);
    assert.ok(kitchenStock.items.length && kitchenStock.items.every(i=>!i.bottle_ml));
    assert.equal((await request(crossRole,barUrl)).status,403);
    await ok(a,'/settings/users/'+customWaiter.id,{...profile,email:crossRoleEmail,role:'WAITER',active:true,
      permissions:['BAR_VIEW','BAR_ISSUE','INVENTORY_UPLOAD','BAR_REPORT','PURCHASE_VIEW','BAR_RETURN']},'PUT');
    const storeUser=await login(testStore.slug,crossRoleEmail,password);
    await ok(storeUser,'/inventory/opening-stock/import',upload);
    assert.equal((await request(storeUser,'/inventory/opening-stock/import',{...upload,area:'KITCHEN'})).status,403);
    const bottles=(await ok(storeUser,stockUrl)).items;
    assert.ok(bottles.length && bottles.every(i=>i.bottle_ml));
    assert.equal((await request(crossRole,stockUrl)).status,401,'changing permissions revokes the old session');
    assert.equal((await request(storeUser,'/inventory/recipes?outletId='+outlet.id)).status,403);
    assert.equal((await request(storeUser,'/inventory/consumptions?branchId='+stockBranch)).status,403);
    assert.ok((await ok(storeUser,'/inventory/purchases?branchId='+stockBranch)).orders.every(o=>o.lines.every(l=>l.bottleMl)));
    const post={branchId:stockBranch,date:todayBar,lines:[{itemId:bottles[0].id,bottles:1}]};
    await ok(storeUser,'/inventory/bar',{...post,kind:'ISSUE'});
    assert.equal((await request(storeUser,'/inventory/bar',{...post,kind:'RETURN'})).status,403);
    const storeReport=await ok(storeUser,barUrl+'&report=true');
    assert.ok(storeReport.items.every(i=>!('consumed_ml' in i)&&!('waste_ml' in i)&&!('opening_ml' in i)));
    assert.equal(storeReport.items.find(i=>i.id===bottles[0].id).store_close,1);
    const created = await ok(a, '/settings/users', create);
    const manager = await login(testStore.slug, email, password);
    assert.deepEqual(manager.data.user.permissions, ['DASHBOARD', 'ORDER', 'PRINT']);
    assert.equal(Number(manager.data.user.discount_limit_value), 0, 'unspecified staff discount limit defaults to zero');
    assert.equal(Number(manager.data.user.discount_limit_percent), 0, 'legacy staff discount limit also defaults to zero');
    assert.deepEqual(manager.data.outlets.map(row => row.id), [outlet.id]);
    assert.equal((await request(manager, '/orders?outletId=' + outlet.id)).status, 200);
    denied(await request(manager, '/orders?outletId=' + otherBranch.id));
    denied(await request(manager, '/settings'), [403]);

    const zeroLimitEmail = 'zero-limit-' + suffix + '@saffron.test';
    const zeroLimitTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Zero limit ' + suffix, section: 'Discount checks', seats: 2 });
    const zeroLimitUser = await ok(a, '/settings/users', { name: 'Zero limit waiter', email: zeroLimitEmail, password,
      role: 'WAITER', outletIds: [outlet.id], permissions: ['ORDER', 'DISCOUNT'] });
    const zeroLimitLogin = await login(testStore.slug, zeroLimitEmail, password);
    assert.equal(Number(zeroLimitUser.discount_limit_value), 0);
    let zeroLimitOrder = await ok(zeroLimitLogin, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: zeroLimitTable.id, covers: 1, notes: '', customerName: '' });
    zeroLimitOrder = await ok(zeroLimitLogin, `/orders/${zeroLimitOrder.id}/items`, { version: zeroLimitOrder.version, menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    assert.equal((await request(zeroLimitLogin, `/orders/${zeroLimitOrder.id}`, { version: zeroLimitOrder.version, notes: '', customerName: '', discount: 1 }, 'PATCH')).status, 422,
      'a staff login without a configured limit cannot add a discount');

    await ok(a, '/settings/users/' + created.id, { ...profile, active: true, permissions: ['USERS', 'SETTINGS'] }, 'PUT');
    assert.equal((await request(manager, '/auth/me')).status, 401);
    const updated = await login(testStore.slug, email, password);
    assert.equal((await request(updated, '/settings')).status, 200);
    assert.equal((await request(updated, '/orders?outletId=' + outlet.id)).status, 403);
    assert.equal((await request(updated, '/settings/users', { ...create, email: 'forbidden-' + email })).status, 403);
    assert.equal((await request(updated, '/settings/branches', { name: 'Forbidden', address: '' })).status, 403);
  });
  await t.test('bulk prices are atomic, outlet scoped and safe to retry', async () => {
    const updates = { outletId: outlet.id, changes: [{ itemId: itemA.id, expectedPrice: 100, price: 105 }] };
    const url = '/settings/items/prices';
    denied(await request(cashier, url, updates, 'PUT'), [403]);
    denied(await request(a, url, { ...updates, outletId: secondOutlet.id }, 'PUT'), [404]);
    denied(await request(b, url, updates, 'PUT'));
    const conflict = await request(a, url, { ...updates, changes: [...updates.changes,
      { itemId: itemB.id, expectedPrice: 1, price: 90 }] }, 'PUT');
    assert.equal(conflict.status, 409);
    assert.equal((await ok(a, url, updates, 'PUT')).updated, 1);
    assert.equal((await ok(a, url, updates, 'PUT')).updated, 0);
    assert.equal((await ok(a, url, { ...updates, changes: [{ itemId: itemA.id, expectedPrice: 105, price: 100 }] }, 'PUT')).updated, 1);
    const unavailable = { outletId: outlet.id, changes: [{ itemId: itemA.id, expectedAvailable: true, available: false }] };
    assert.equal((await ok(a, url, unavailable, 'PUT')).updated, 1);
    assert.equal((await ok(a, '/catalog?outletId=' + outlet.id)).items.find(row => row.id === itemA.id).available, false);
    assert.equal((await request(a, url, unavailable, 'PUT')).status, 409);
    const restored = { outletId: outlet.id, changes: [{ itemId: itemA.id, expectedPrice: 100, price: 103, expectedAvailable: false, available: true }] };
    assert.equal((await ok(a, url, restored, 'PUT')).updated, 1);
    const final = (await ok(a, '/catalog?outletId=' + outlet.id)).items.find(row => row.id === itemA.id);
    assert.equal(Number(final.price), 103);
    assert.equal(final.available, true);
    assert.equal((await ok(a, url, { outletId: outlet.id, changes: [{ itemId: itemA.id, expectedPrice: 103, price: 100 }] }, 'PUT')).updated, 1);
  });
  await t.test('outlet item imports preview and create only dependent menu masters', async () => {
    const row = { row: 2, name: 'Excel test ' + suffix, category: 'Import category', group: 'Import group', department: 'Pantry', description: '',
      price: 45.5, unit: 'Test portion', tax: 'Test GST', taxRate: 5, available: true, variants: [], modifiers: [] };
    const data = { outletId: secondOutlet.id, rows: [row] };
    const previewPath = '/settings/items/import/preview';
    const confirmPath = '/settings/items/import/confirm';
    denied(await request(cashier, previewPath, data), [403]);
    denied(await request(b, confirmPath, data));
    const invalid = { ...data, rows: [row, { ...row, row: 3, price: null, name: 'Invalid import' }] };
    const issues = await ok(a, previewPath, invalid);
    assert.ok(issues.issues.some(issue => issue.row === 3 && issue.field === 'price'));
    assert.equal((await request(a, confirmPath, invalid)).status, 422);
    const before = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    assert.equal(before.items.length, 0);
    assert.equal(before.categories.length, 0);
    assert.equal(before.units.length, 0);
    const checked = await ok(a, previewPath, data);
    assert.deepEqual(checked.groups, ['Import group']);
    assert.deepEqual(checked.categories, ['Import category']);
    assert.deepEqual(checked.units, ['Test portion']);
    assert.deepEqual(checked.taxes, ['Test GST']);
    assert.deepEqual(checked.issues, []);
    assert.equal((await ok(a, confirmPath, data)).imported, 1);
    const result = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    const imported = result.items.find(item => item.name === row.name);
    assert.equal(imported.category_id, result.categories[0].id);
    assert.equal(result.categories[0].group_id, result.groups.find(group => group.name === 'Import group').id);
    assert.equal(imported.unit_id, result.units[0].id);
    assert.equal(imported.tax_id, result.taxes[0].id);
    assert.equal(result.tables.length, before.tables.length);
    assert.equal(Number(imported.tax_rate), 5);
    assert.equal((await request(a, confirmPath, data)).status, 422);
    const unit = await ok(a, '/settings/menu-masters/units', { outletId: outlet.id, name: 'Main portion' });
    denied(await request(a, '/settings/menu-masters/units/' + unit.id, { outletId: secondOutlet.id, name: 'Wrong outlet' }, 'PUT'), [404]);
    await ok(a, '/settings/menu-masters/taxes/' + imported.tax_id, { outletId: secondOutlet.id, name: row.tax, rate: 12 }, 'PUT');
    const afterRate = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    assert.equal(Number(afterRate.items[0].tax_rate), 12);
    const otherCatalog = await ok(a, '/catalog?outletId=' + outlet.id);
    assert.ok(!otherCatalog.items.some(item => item.name === row.name));
    const sharedImport = { outletId: secondOutlet.id, rows: [{ ...row, name: 'Z shared import ' + suffix,
      taxRate: 12, additionalGroups: ['Second import group'] }] };
    const sharedPreview = await ok(a, previewPath, sharedImport);
    assert.deepEqual(sharedPreview.issues, []);
    assert.ok(sharedPreview.groups.includes('Second import group'));
    await ok(a, confirmPath, sharedImport);
    const sharedCatalog = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    const sharedCategory = sharedCatalog.categories.find(category => category.id === result.categories[0].id);
    assert.ok(sharedCategory.group_ids.includes(sharedCatalog.groups.find(group => group.name === 'Second import group').id));
  });
  await t.test('Windows PCs keep independent routes and can be selected as the default', async () => {
    const catalog = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    const category = catalog.categories[0];
    assert.ok(category);
    const printers = [{ alias: 'win-' + 'a'.repeat(32), name: 'Windows Counter' }, { alias: 'win-' + 'b'.repeat(32), name: 'Windows Copy' }];
    const setup = { outletId: secondOutlet.id, pcId: '1'.repeat(32), makeDefault: true, printers, kot: [{ categoryId: category.id, alias: printers[0].alias }],
      bills: printers.map(row => row.alias) };
    const endpoint = '/settings/windows-printer-routes';
    denied(await request(b, endpoint, setup, 'PUT'));
    denied(await request(a, endpoint, { ...setup, kot: [{ categoryId: categoryA.id, alias: printers[0].alias }] }, 'PUT'), [404]);
    assert.equal((await ok(a, '/catalog?outletId=' + secondOutlet.id)).printers.length, 0);
    await ok(a, endpoint, setup, 'PUT');
    await ok(a, endpoint, setup, 'PUT');
    const saved = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    assert.equal(saved.printers.filter(row => row.is_receipt).length, 2);
    assert.equal(saved.routes.length, 1);
    assert.equal(saved.routes[0].printer_id, saved.printers.find(row => row.device_key === printers[0].alias).id);
    const otherPrinter = { alias: 'win-' + 'c'.repeat(32), name: printers[0].name };
    const other = { ...setup, pcId: '2'.repeat(32), makeDefault: false, printers: [otherPrinter],
      kot: [{ categoryId: category.id, alias: otherPrinter.alias }], bills: [otherPrinter.alias] };
    await ok(a, endpoint, other, 'PUT');
    const two = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    assert.equal(two.routes.length, 2);
    assert.equal(two.printers.filter(row => row.pc_id === setup.pcId && row.is_receipt).length, 2);
    assert.equal(two.outlet.default_print_pc, setup.pcId);
    const routing = { outletId: secondOutlet.id, items: [{ menuItemId: catalog.items[0].id, quantity: 1 }] };
    const phone = await ok(a, '/printing/preview', routing);
    const workstation = await ok(a, '/printing/preview', routing, 'POST', { 'X-Print-PC': other.pcId });
    assert.equal(phone.groups[0].printer.device_key, printers[0].alias);
    assert.equal(workstation.groups[0].printer.device_key, otherPrinter.alias);
    await ok(a, endpoint, { ...other, makeDefault: true }, 'PUT');
    assert.equal((await ok(a, '/catalog?outletId=' + secondOutlet.id)).outlet.default_print_pc, other.pcId);
  });
  await t.test('one PC queues a three-category KOT and a two-category KOT to different printers', async () => {
    const pcId = '1'.repeat(32);
    const choices = ['Hot station', 'Cold station'].map((name, i) => ({ name, alias: 'win-' + String(i + 6).repeat(32) }));
    const groups = [];
    for (let i = 0; i < 5; i++) {
      const category = await ok(a, '/settings/categories', { outletId: secondOutlet.id, name: 'Split category ' + i, department: 'KOT', sortOrder: i });
      const item = await ok(a, '/settings/items', { outletId: secondOutlet.id, categoryId: category.id, name: 'Split item ' + i, description: '',
        price: 50, taxRate: 5, available: true, variants: [], modifiers: [] });
      groups.push({ categoryId: category.id, itemId: item.id, alias: choices[i < 3 ? 0 : 1].alias, name: item.name });
    }
    await ok(a, '/settings/windows-printer-routes', { outletId: secondOutlet.id, pcId, makeDefault: false, printers: choices,
      kot: groups.map(({ categoryId, alias }) => ({ categoryId, alias })), bills: [choices[0].alias] }, 'PUT');
    const table = await ok(a, '/settings/tables', { outletId: secondOutlet.id, name: 'Print split', section: 'Dining', seats: 4 });
    let order = await ok(a, '/orders', { outletId: secondOutlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 2, notes: '', customerName: '' });
    for (const { itemId } of groups) {
      order = await ok(a, '/orders/' + order.id + '/items', { version: order.version, menuItemId: itemId, quantity: 1, variant: '', modifiers: [], notes: '' });
    }
    order = await ok(a, '/orders/' + order.id + '/send', { version: order.version }, 'POST', { 'X-Print-PC': pcId });
    assert.equal(order.kots.length, 2);
    const kotIds = new Set(order.kots.map(kot => kot.id));
    const jobs = (await ok(a, '/printing/jobs?outletId=' + secondOutlet.id)).filter(job => kotIds.has(job.reference_id));
    assert.equal(jobs.length, 2);
    for (const choice of choices) {
      const job = jobs.find(job => job.device_key === choice.alias);
      const expected = groups.filter(group => group.alias === choice.alias).map(group => group.name).sort();
      assert.equal(job?.status, 'PENDING');
      assert.deepEqual(job.payload.lines.map(item => item.name).sort(), expected);
    }
    const originalOrder = await ok(a, '/orders/' + order.id + '/bills', { version: order.version });
    const originalBill = originalOrder.bills.find(bill => bill.status === 'OPEN');
    const cancelled = await ok(a, '/bills/' + originalBill.id + '/cancel', { version: originalBill.version, reason: 'Correct billed items' });
    assert.equal(cancelled.status, 'CANCELLED');
    order = await ok(a, '/orders/' + order.id);
    const removed = order.items.find(line => line.menu_item_id === groups[0].itemId);
    order = await ok(a, '/orders/' + order.id + '/items/' + removed.id + '/cancel', { version: order.version, reason: 'Guest removed dish' });
    assert.ok(order.items.find(line => line.id === removed.id).cancelled);
    const cancellations = (await ok(a, '/printing/jobs?outletId=' + secondOutlet.id)).filter(job => job.document_type === 'KOT_CANCEL');
    assert.equal(cancellations.length, 1);
    assert.equal(cancellations[0].device_key, choices[0].alias);
    const originalKotJob = jobs.find(job => job.device_key === choices[0].alias);
    assert.equal(cancellations[0].printer_id, originalKotJob.printer_id);
    assert.equal(cancellations[0].original_job_id, originalKotJob.id);
    assert.equal(cancellations[0].payload.title, 'VOID KOT');
    assert.equal(cancellations[0].payload.reason, 'Guest removed dish');
    assert.deepEqual(cancellations[0].payload.lines.map(line => line.name), [groups[0].name]);
    order = await ok(a, '/orders/' + order.id + '/items', { version: order.version, menuItemId: groups[4].itemId, quantity: 2, variant: '', modifiers: [], notes: '' });
    order = await ok(a, '/orders/' + order.id + '/send', { version: order.version }, 'POST', { 'X-Print-PC': pcId });
    order = await ok(a, '/orders/' + order.id + '/bills', { version: order.version });
    const replacement = await ok(a, '/bills/' + order.bills.find(bill => bill.status === 'OPEN').id);
    assert.notEqual(replacement.id, originalBill.id);
    assert.ok(replacement.items.every(line => line.name !== groups[0].name));
    assert.equal(replacement.items.filter(line => line.name === groups[4].name).reduce((sum, line) => sum + line.quantity, 0), 3);
    const target = '/bills/' + replacement.id;
    const printPc = { 'X-Print-PC': pcId };
    const paid = await ok(a, target + '/settle', { version: replacement.version, cashTendered: Number(replacement.total),
      payments: [{ method: 'CASH', amount: Number(replacement.total), reference: '' }] }, 'POST', printPc);
    const correction = { reason: 'Cash selected in error', payment: { version: paid.version,
      payments: [{ method: 'UPI', amount: Number(paid.total), reference: 'QA-UPI-RECEIPT' }] } };
    denied(await request(b, target + '/correct-payment', correction, 'POST', printPc));
    const corrected = await ok(a, target + '/correct-payment', correction, 'POST', printPc);
    assert.equal(corrected.bill_number, paid.bill_number);
    assert.equal(corrected.payments[0].method, 'UPI');
    assert.equal(corrected.receipt.title, 'CORRECTED RECEIPT');
    denied(await request(a, target + '/correct-payment', correction, 'POST', printPc), [409]);
    const refund = { version: corrected.version, reason: 'Guest requested refund', refundReference: 'QA-REFUND-REF', reopen: true };
    const reversed = await ok(a, target + '/reverse', refund);
    // A paid bill reversed with reopen=true keeps its bill identity in EDITING
    // so the order can be corrected and billed again under the same number.
    assert.equal(reversed.status, 'EDITING');
    assert.deepEqual(reversed.payments, [], 'reversed payments are excluded from active bill payments');
    assert.equal(reversed.reversal.refund_reference, refund.refundReference);
    const beforeDelete = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    const removedPrinter = beforeDelete.printers.find(printer => printer.device_key === choices[0].alias);
    const removePrinter = '/settings/outlets/' + secondOutlet.id + '/printer-assignments/' + removedPrinter.id;
    denied(await request(b, removePrinter, undefined, 'DELETE'));
    assert.equal((await request(a, removePrinter, undefined, 'DELETE', { 'Content-Type': '' })).status, 415);
    await ok(a, removePrinter, {}, 'DELETE');
    const afterDelete = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    assert.equal(afterDelete.printers.find(printer => printer.id === removedPrinter.id).is_receipt, false);
    assert.ok(afterDelete.routes.every(route => route.printer_id !== removedPrinter.id));
    assert.ok(afterDelete.routes.some(route => route.pc_id === pcId));
    const preserved = await ok(a, '/printing/jobs?outletId=' + secondOutlet.id);
    assert.ok(preserved.some(job => job.id === jobs.find(job => job.device_key === choices[0].alias).id && job.status === 'PENDING'));
    denied(await request(a, target + '/reverse', refund), [409]);
    assert.equal((await ok(a, '/orders/' + order.id)).status, 'OPEN');
  });
  await t.test('NC departments, zero bills, branch sequences and KOT voids', async () => {
    const branch = await ok(a, '/settings/branches', { name: 'NC Verification', address: '' });
    const otherBranch = await ok(a, '/settings/branches', { name: 'Independent NC Verification', address: '' });
    async function prep(branchId, name) {
      const loc = await ok(a, '/settings/outlets', { branchId, name, serviceModes: ['DINE_IN'], paymentMethods: ['CASH'], currency: 'INR', timezone: 'Asia/Kolkata' });
      const category = await ok(a, '/settings/categories', { outletId: loc.id, name: 'Meals', department: 'KOT', sortOrder: 0 });
      const item = await ok(a, '/settings/items', { outletId: loc.id, categoryId: category.id, name: 'Staff Meal', description: '', price: 100, taxRate: 5,
        available: true, variants: [], modifiers: [] });
      await ok(a, '/settings/printers', { outletId: loc.id, name: 'Both', deviceKey: 'qa-nc', documentType: 'BOTH', paperWidth: 80, copies: 1,
        enabled: true, isFallback: true, isReceipt: true, template: 'STANDARD' });
      const department = await ok(a, '/settings/nc-departments', { outletId: loc.id, name: 'Staff meals', active: true });
      return { loc, item, department };
    }
    async function sent(setup, name, nc) {
      const table = await ok(a, '/settings/tables', { outletId: setup.loc.id, name, section: 'Dining', seats: 4 });
      let row = await ok(a, '/orders', { outletId: setup.loc.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 1, notes: '', customerName: '' });
      row = await ok(a, '/orders/' + row.id + '/items', { version: row.version, menuItemId: setup.item.id, quantity: 2, variant: '', modifiers: [], notes: '' });
      const send = '/orders/' + row.id + '/send';
      if (nc) {
        denied(await request(a, send, { version: row.version, ncDepartmentId: setup.department.id }), [422]);
        denied(await request(a, send, { version: row.version, ncDepartmentId: crypto.randomUUID(), ncReason: 'Wrong department' }), [422]);
      }
      return ok(a, send, { version: row.version, ...(nc ? { ncDepartmentId: setup.department.id, ncReason: 'Staff lunch' } : {}) });
    }
    async function makeBill(row, ncBill, expected) {
      const result = await ok(a, '/orders/' + row.id + '/bills', { version: row.version, ncBill });
      const bill = result.bills.find(entry => entry.status === 'OPEN');
      assert.equal(bill.bill_number, expected);
      assert.equal(Number(bill.total), ncBill ? 0 : 210);
      assert.equal(bill.non_chargeable, ncBill);
      return bill;
    }
    const first = await prep(branch.id, 'NC Counter One');
    const second = await prep(branch.id, 'NC Counter Two');
    const independent = await prep(otherBranch.id, 'NC Separate Branch');
    assert.ok((await ok(a, '/catalog?outletId=' + first.loc.id)).ncDepartments.some(row => row.id === first.department.id));
    denied(await request(b, '/settings/nc-departments', { outletId: first.loc.id, name: 'Wrong tenant', active: true }));
    const normalFirst = await sent(first, 'Regular', false);
    denied(await request(a, '/orders/' + normalFirst.id + '/bills', { version: normalFirst.version, ncBill: true }), [422]);
    await makeBill(normalFirst, false, 'BILL-1');
    await makeBill(await sent(second, 'Regular', false), false, 'BILL-2');
    await makeBill(await sent(independent, 'Regular', false), false, 'BILL-1');
    const nc = await sent(first, 'NC', true);
    assert.equal(Number(nc.total),0);
    assert.equal(nc.kots[0].nc_department_name,'Staff meals');
    assert.equal(nc.items[0].non_chargeable,true);
    const firstBill = await makeBill(nc, true, 'NC-BILL-1');
    await makeBill(await sent(second, 'NC', true), true, 'NC-BILL-2');
    await makeBill(await sent(independent, 'NC', true), true, 'NC-BILL-1');
    const completed = await ok(a, '/bills/' + firstBill.id + '/settle', { version: firstBill.version, payments: [] });
    assert.equal(completed.status,'PAID');
    assert.equal(completed.receipt.title,'NC BILL');
    assert.deepEqual(completed.payments,[]);
    const voidOrder = await sent(first, 'Void', true);
    const voidKot = voidOrder.kots[0];
    await ok(a, '/kots/' + voidKot.id + '/cancel', { reason: 'Duplicate staff meal' });
    await ok(a, '/settings/nc-departments/' + first.department.id, { outletId:first.loc.id,name:'Renamed department',active:false }, 'PUT');
    const query = '?outletId=' + first.loc.id + '&from=2020-01-01&to=2020-01-02';
    const day = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata' }).format(new Date());
    const dates = query.replace('2020-01-01',day).replace('2020-01-02',day);
    const report = await ok(a, '/reports/nc-kots' + dates);
    assert.equal(report.rows.length, 2);
    assert.ok(report.rows.every(row => row.department === 'Staff meals' && row.nc_reason === 'Staff lunch'));
    assert.equal(report.rows.find(row => row.id === voidKot.id).void_reason,'Duplicate staff meal');
    const departmentTotals = await ok(a, '/reports/nc-department-totals' + dates + '&department=Staff%20meals&size=200');
    assert.deepEqual(departmentTotals.departments, ['Staff meals']);
    assert.equal(departmentTotals.rows.length, 1);
    assert.equal(departmentTotals.rows[0].department, 'Staff meals');
    assert.equal(Number(departmentTotals.rows[0].nc_kot_count), 1);
    assert.equal(Number(departmentTotals.rows[0].quantity), 2);
    assert.equal(Number(departmentTotals.rows[0].total_value_before_nc), 210);
    const printJobs = await ok(a,'/printing/jobs?outletId=' + first.loc.id);
    const originalJob = printJobs.find(job => job.reference_id === voidKot.id && job.document_type === 'KOT');
    const voidJob = printJobs.find(job => job.reference_id === voidKot.id && job.document_type === 'KOT_CANCEL');
    assert.equal(voidJob.printer_id, originalJob.printer_id);
    assert.equal(voidJob.original_job_id, originalJob.id);
    assert.equal(voidJob.payload.title, 'VOID KOT');
    assert.equal(voidJob.payload.originalReference, voidKot.kot_number);
    assert.equal(voidJob.payload.reason, 'Duplicate staff meal');
    assert.deepEqual(voidJob.payload.lines.map(line => line.name), ['Staff Meal']);
    assert.equal(voidJob.payload.lines[0].quantity,2);
    assert.ok(printJobs.some(job => job.reference_id === nc.kots[0].id && job.payload.ncDepartment === 'Staff meals'));
  });
  await t.test('table session uniqueness and exact immutable item variants', async () => {
    const branchId = outlet.branch_id;
    const steward = await ok(a, '/settings/stewards', { branchId, name: 'QA Waiter', active: true });
    const inactive = await ok(a, '/settings/stewards', { branchId, name: 'Inactive QA Steward', active: false });
    const sameBranchSteward = await ok(a, '/settings/stewards', { branchId, name: 'Shared Branch Steward', active: true });
    const foreignBranch = await ok(a, '/settings/branches', { name: 'Foreign steward branch ' + suffix, address: '' });
    await ok(a, '/settings/outlets', { branchId: foreignBranch.id, name: 'Foreign steward outlet ' + suffix,
      serviceModes: ['DINE_IN'], paymentMethods: ['CASH'], currency: 'INR', timezone: 'Asia/Kolkata' });
    const other = await ok(a, '/settings/stewards', { branchId: foreignBranch.id, name: 'Other Branch Steward', active: true });
    denied(await request(b, '/settings/stewards', { branchId, name: 'Cross-tenant steward', active: true }));
    const draftTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Waiter-only ' + suffix, section: 'Dining', seats: 2 });
    const draftRequest = { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: draftTable.id, covers: 2, notes: '', customerName: '', stewardId: steward.id };
    let draft = await ok(a, '/orders', draftRequest);
    assert.equal(draft.status, 'DRAFT');
    assert.equal((await ok(a, '/catalog?outletId=' + outlet.id)).tables.find(row => row.id === draftTable.id).active_order_id, null);
    assert.ok(!(await ok(a, '/orders?outletId=' + outlet.id)).some(row => row.id === draft.id));
    const reopenedDraft = await ok(a, '/orders', draftRequest);
    assert.equal(reopenedDraft.id, draft.id, 'reopening a waiter-only table should reuse its empty draft');
    draft = await ok(a, `/orders/${draft.id}/items`, { version: reopenedDraft.version, menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    assert.equal(draft.status, 'OPEN');
    const occupiedDraftTable = (await ok(a, '/catalog?outletId=' + outlet.id)).tables.find(row => row.id === draftTable.id);
    assert.equal(occupiedDraftTable.active_order_id, draft.id);
    assert.equal(occupiedDraftTable.order_status, 'OPEN');
    const orderInput = { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 2, notes: 'Verification only', customerName: '' };
    denied(await request(a, '/orders', { ...orderInput, stewardId: inactive.id }), [422]);
    denied(await request(a, '/orders', { ...orderInput, stewardId: other.id }), [422]);
    assert.ok((await ok(a, '/catalog?outletId=' + outlet.id)).stewards.some(row => row.id === steward.id && row.active));
    order = await ok(a, '/orders', { ...orderInput, stewardId: steward.id });
    await ok(a, '/settings/stewards/' + steward.id, { branchId, name: 'Renamed QA Steward', active: false }, 'PUT');
    assert.equal((await ok(a, '/orders/' + order.id)).waiter_name, 'QA Waiter');
    assert.match(order.order_number, /^ORD-/);
    assert.equal(order.waiter_name, 'QA Waiter');
    assert.equal(order.status, 'DRAFT');
    const openOrders = await ok(a, '/orders?outletId=' + outlet.id);
    assert.ok(!openOrders.some(row => row.id === order.id));
    denied(await request(a, '/orders', { outletId: outlet.id, serviceMode: 'DELIVERY', covers: 1, notes: '', customerName: '' }), [400,422]);
    order = await ok(a, `/orders/${order.id}/items`, { version: order.version, menuItemId: itemA.id, quantity: 2, variant: '', modifiers: [], notes: 'Less spicy' });
    assert.equal(order.status, 'OPEN');
    const liveOrder = (await ok(a, '/orders?outletId=' + outlet.id)).find(row => row.id === order.id);
    assert.equal(liveOrder.items[0].name, itemA.name, 'active order lists should include the current item lines for live floor monitoring');
    assert.equal(Number(liveOrder.items[0].quantity), 2);
    assert.equal((await ok(a, '/catalog?outletId=' + outlet.id)).tables.find(row => row.id === table.id).active_order_id, order.id);
    const resumed = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 2, notes: '', customerName: '' });
    assert.equal(resumed.id, order.id, 'opening an occupied table resumes its order');
    const sharedWaiterOrder = await ok(a, '/orders', { outletId: secondOutlet.id, serviceMode: 'DINE_IN',
      tableId: (await ok(a, '/settings/tables', { outletId: secondOutlet.id, name: 'Shared waiter ' + suffix, section: 'Dining', seats: 2 })).id,
      covers: 1, notes: '', customerName: '', stewardId: sameBranchSteward.id });
    assert.equal(sharedWaiterOrder.waiter_name, 'Shared Branch Steward');
    const itemLine = order.items.find(line => line.menu_item_id === itemA.id);
    order = await ok(a, `/orders/${order.id}/items/${itemLine.id}`, {
      version: order.version, quantity: itemLine.quantity, notes: 'Extra spicy, serve cold',
    }, 'PATCH');
    assert.equal(order.items.find(line => line.id === itemLine.id).notes, 'Extra spicy, serve cold');
    order = await ok(a, `/orders/${order.id}/items`, { version: order.version, menuItemId: itemB.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    denied(await request(a, `/orders/${order.id}/items`, { version: order.version + 1, menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [], notes: '' }), [409]);
    denied(await request(cashier, `/orders/${order.id}`, { version: order.version, notes: '', customerName: '', discount: 20 }, 'PATCH'), [403]);
    assert.equal(Number(order.subtotal), 280); assert.equal(Number(order.total), 294);
    denied(await request(b, `/orders/${order.id}`));
    denied(await request(b, `/orders/${order.id}/items`, { version: order.version, menuItemId: itemB.id, quantity: 1, variant: '', modifiers: [], notes: '' }));
  });
  await t.test('unmapped routing fails atomically without losing any items', async () => {
    const preview = await ok(a, '/printing/preview', { outletId: outlet.id, items: [{ menuItemId: itemA.id, quantity: 2 }, { menuItemId: itemB.id, quantity: 1 }] });
    assert.ok(preview.unmapped.length > 0);
    denied(await request(a, `/orders/${order.id}/send`, { version: order.version }), [422]);
    const unchanged = await ok(a, `/orders/${order.id}`);
    assert.equal(unchanged.version, order.version);
    assert.ok(unchanged.items.every(i => Number(i.sent_quantity) === 0));
    assert.equal(unchanged.kots.length, 0);
    await ok(a, '/settings/routes', { outletId: outlet.id, routes: [{ categoryId: categoryA.id, printerId: kitchen.id }, { categoryId: categoryB.id, printerId: drinks.id }] }, 'PUT');
  });
  await t.test('category split KOT is idempotent and snapshots both printer groups', async () => {
    const key = crypto.randomUUID();
    const version = order.version;
    order = await ok(a, `/orders/${order.id}/send`, { version }, 'POST', { 'Idempotency-Key': key });
    const again = await ok(a, `/orders/${order.id}/send`, { version }, 'POST', { 'Idempotency-Key': key });
    assert.equal(again.version, order.version); assert.equal(order.kots.length, 2);
    assert.ok(order.items.every(i => Number(i.sent_quantity) === Number(i.quantity)));
    const jobs = await ok(a, `/printing/jobs?outletId=${outlet.id}`);
    assert.equal(jobs.filter(j => j.document_type === 'KOT').length, 2);
    assert.ok(jobs.every(j => j.status === 'PENDING'));
    assert.equal(jobs.flatMap(j => j.payload.lines).find(line => line.name === itemA.name)?.notes, 'Extra spicy, serve cold');
    denied(await request(a, `/orders/${order.id}/send`, { version: order.version }, 'POST', { 'Idempotency-Key': key }), [409]);
    denied(await request(a, `/orders/${order.id}/items/${order.items[0].id}`, { version: order.version, quantity: 5, notes: '' }, 'PATCH'), [400,409,422]);
  });
  await t.test('printer claims enforce tenant, outlet, claimant and retry rules', async () => {
    const claimed = await ok(printUser, '/printing/claim', { outletId: outlet.id, deviceKeys: ['test-kitchen'] });
    assert.equal(claimed.jobs.length, 1);
    const job = claimed.jobs[0];
    denied(await request(b, `/printing/jobs/${job.id}/ack`, { claimToken: job.claim_token, status: 'PRINTED', error: '' }));
    denied(await request(cashier, `/printing/jobs/${job.id}/ack`, { claimToken: job.claim_token, status: 'PRINTED', error: '' }), [403,404,409]);
    denied(await request(printUser, `/printing/jobs/${job.id}/ack`, { claimToken: crypto.randomUUID(), status: 'PRINTED', error: '' }), [403,409]);
    await ok(printUser, `/printing/jobs/${job.id}/ack`, { claimToken: job.claim_token, status: 'FAILED', error: 'Automated test: no hardware connected' });
    const retried = await ok(a, `/printing/jobs/${job.id}/retry`, { reason: 'Automated test verified no physical output; possible duplicate output acknowledged.' });
    assert.equal(retried.status, 'PENDING');
    assert.equal(retried.original_job_id, job.id);
  });
  await t.test('item-quantity split bills conserve tax, discount and allocations', async () => {
    const qrDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_MIGRATION_USERNAME, password: env.DB_MIGRATION_PASSWORD });
    await qrDb.connect();
    try {
      await qrDb.query("insert into tenant_payment_qr_targets(tenant_id,method_code,target) values($1,'UPI','qa@bank') on conflict(tenant_id,method_code) do update set target=excluded.target", [a.data.tenant.id]);
    } finally { await qrDb.end(); }
    order = await ok(a, `/orders/${order.id}`, { version: order.version, notes: 'Verification only', customerName: '', discount: 10 }, 'PATCH');
    const ai = order.items.find(i => i.menu_item_id === itemA.id);
    const bi = order.items.find(i => i.menu_item_id === itemB.id);
    order = await ok(a, `/orders/${order.id}/bills`, { version: order.version, groups: [{ items: [{ itemId: ai.id, quantity: 1 }] }, { items: [{ itemId: ai.id, quantity: 1 }, { itemId: bi.id, quantity: 1 }] }] });
    assert.equal(order.bills.length, 2);
    assert.equal(Math.round(order.bills.reduce((sum, x) => sum + Number(x.total), 0) * 100), 28350);
    assert.equal(order.status, 'BILL_PENDING');
    const tableStatus = (await ok(a, '/catalog?outletId=' + outlet.id)).tables.find(row => row.id === table.id);
    assert.equal(tableStatus.active_order_id, order.id);
    assert.equal(tableStatus.order_status, 'BILL_PENDING');
    assert.deepEqual(tableStatus.pending_bills.map(bill => bill.id).sort(), order.bills.map(bill => bill.id).sort(), 'table catalog should list each outstanding split bill');
    assert.ok(tableStatus.pending_bills.every(bill => bill.status === 'OPEN' && Number(bill.balance_due) > 0));
  });
  await t.test('settlement rejects imbalance, is exactly once, and releases table only after all splits', async () => {
    const first = await ok(a, `/bills/${order.bills[0].id}`);
    assert.match(first.bill_number, /^BILL-/);
    assert.match(first.order_number, /^ORD-/);
    assert.equal(first.order.table_name, 'T1');
    assert.equal(first.change, undefined);
    const billList = await ok(a, '/bills?outletId=' + outlet.id);
    assert.equal(billList.find(bill => bill.id === first.id).bill_number, first.bill_number);
    const previews = (await ok(a, '/printing/jobs?outletId=' + outlet.id)).filter(job =>
      job.document_type === 'BILL_PREVIEW' && order.bills.some(bill => bill.id === job.reference_id));
    assert.equal(previews.length, 4, 'each of the two split bills should print once to each selected receipt printer');
    for (const bill of order.bills) {
      const billPreviews = previews.filter(job => job.reference_id === bill.id);
      assert.deepEqual(billPreviews.map(job => job.printer_id).sort(), [receipt.id, secondReceipt.id].sort());
      assert.ok(billPreviews.every(job => job.payload.title === 'BILL PREVIEW' && job.payload.payments.length === 0));
      assert.ok(billPreviews.every(job => job.payload.paymentQrPayload === `upi://pay?pa=qa@bank&am=${Number(bill.total).toFixed(2)}&cu=INR`), 'unpaid print previews must include the UPI QR payload for that bill total');
      assert.ok(billPreviews.every(job => job.payload.lines.every(line => !('notes' in line))));
    }
    const tickets = (await ok(a, '/kots?outletId=' + outlet.id)).filter(ticket => ticket.order_id === order.id);
    assert.equal(tickets.length, 2);
    assert.ok(tickets.every(ticket => /^KOT-/.test(ticket.kot_number)));
    denied(await request(a, `/bills/${first.id}/settle`, { version: first.version, payments: [{ method: 'CASH', amount: 1, reference: '' }] }), [400,422]);
    denied(await request(b, `/bills/${first.id}`));
    const total = Number(first.total);
    const cash = Math.min(50, total);
    const payments = [{ method: 'CASH', amount: cash, reference: '' }, ...(total > cash ? [{ method: 'UPI', amount: Number((total-cash).toFixed(2)), reference: `confirmed-${suffix}` }] : [])];
    const body = { version: first.version, payments, cashTendered: cash + 20 };
    const key = crypto.randomUUID();
    const paid = await ok(a, `/bills/${first.id}/settle`, body, 'POST', { 'Idempotency-Key': key });
    assert.equal(paid.status, 'PAID'); assert.equal(Number(paid.change), 20);
    const afterFirstSettlement = (await ok(a, '/catalog?outletId=' + outlet.id)).tables.find(row => row.id === table.id);
    assert.deepEqual(afterFirstSettlement.pending_bills.map(bill => bill.id), [order.bills[1].id], 'settled split bill should disappear while its sibling stays visible');
    const duplicate = await ok(a, `/bills/${first.id}/settle`, body, 'POST', { 'Idempotency-Key': key });
    assert.equal(duplicate.payments.length, paid.payments.length);
    assert.equal((await ok(a, `/orders/${order.id}`)).status, 'BILL_PENDING');
    const receipts = (await ok(a, '/printing/jobs?outletId=' + outlet.id)).filter(job =>
      job.document_type === 'BILL' && job.reference_id === first.id && !job.original_job_id);
    assert.deepEqual(receipts.map(job => job.printer_id).sort(), [receipt.id, secondReceipt.id].sort());
    assert.ok(receipts.every(job => !('paymentQrPayload' in job.payload)), 'settled receipts must not include a payment QR');
    assert.ok(receipts.every(job => job.payload.waiterName === 'QA Waiter' && job.payload.covers === 2));
    assert.ok(receipts.every(job => job.payload.lines.every(line => !('notes' in line))));
    const second = await ok(a, `/bills/${order.bills[1].id}`);
    denied(await request(a, `/bills/${second.id}/cancel`, { version: second.version, reason: 'Must not cancel partly settled split' }), [409,422]);
    await ok(a, `/bills/${second.id}/settle`, { version: second.version, payments: [{ method: 'CARD', amount: Number(second.total), reference: 'receipt-card-' + suffix }] });
    order = await ok(a, `/orders/${order.id}`);
    assert.equal(order.status, 'SETTLED');
    const catalog = await ok(a, `/catalog?outletId=${outlet.id}`);
    assert.ok(!catalog.tables.find(x => x.id === table.id).active_order_id);
    await ok(a, `/bills/${first.id}/reprint`, { reason: 'Verification receipt copy' });
    denied(await request(b, `/bills/${first.id}/reprint`, { reason: 'Cross-tenant copy' }));
  });
  await t.test('group-wise bill split creates only groups containing ordered items', async () => {
    const groupTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Group split ' + suffix, section: 'Dining', seats: 4 });
    let groupedOrder = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: groupTable.id, covers: 2, notes: '', customerName: '' });
    groupedOrder = await ok(a, `/orders/${groupedOrder.id}/items`, { version: groupedOrder.version, menuItemId: itemA.id, quantity: 2, variant: '', modifiers: [], notes: '' });
    groupedOrder = await ok(a, `/orders/${groupedOrder.id}/items`, { version: groupedOrder.version, menuItemId: itemB.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    groupedOrder = await ok(a, `/orders/${groupedOrder.id}/send`, { version: groupedOrder.version });
    const foodLine = groupedOrder.items.find(line => line.menu_item_id === itemA.id);
    const barLine = groupedOrder.items.find(line => line.menu_item_id === itemB.id);
    groupedOrder = await ok(a, `/orders/${groupedOrder.id}/bills`, { version: groupedOrder.version, groups: [
      { items: [{ itemId: foodLine.id, quantity: foodLine.quantity }] },
      { items: [{ itemId: barLine.id, quantity: barLine.quantity }] },
    ] });
    assert.equal(groupedOrder.bills.length, 2, 'the configured but unused Juice group must not create a bill');
    const groupedDetails = await Promise.all(groupedOrder.bills.map(bill => ok(a, `/bills/${bill.id}`)));
    assert.deepEqual(groupedDetails.map(bill => bill.items.map(line => line.menu_item_id)), [[itemA.id], [itemB.id]]);
    await ok(a, `/orders/${groupedOrder.id}/cancel`, { version: groupedOrder.version, reason: 'Automated group-split verification finished' });
  });
  await t.test('different QR guests share one table order and retain the first billing contact', async () => {
    const featureDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
    await featureDb.connect();
    try { await featureDb.query('update tenants set qr_ordering_enabled=true where id=$1', [a.data.tenant.id]); }
    finally { await featureDb.end(); }

    const qrTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'QR shared ' + suffix, section: 'Dining', seats: 4 });
    const branchId = (await ok(a, '/catalog?outletId=' + outlet.id)).outlet.branch_id;
    const steward = await ok(a, '/settings/stewards', { branchId, name: 'QR shared waiter ' + suffix, active: true });
    const code = await ok(a, '/qr/codes', { outletId: outlet.id, tableId: qrTable.id });
    const token = new URL(code.url).pathname.split('/').at(-1);
    async function guestLogin(name, mobile) {
      const result = await request(null, `/qr/public/${token}/session`, { name, mobile });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      return { cookie: result.headers.getSetCookie().find(value => value.startsWith('pos_qr_guest='))?.split(';')[0] };
    }
    const guestA = await guestLogin('Guest A', '6363145587');
    const guestB = await guestLogin('Guest B', '9876501234');
    assert.ok(guestA.cookie && guestB.cookie);
    // Availability applies to this outlet and preserves each item's own setting.
    let probe = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: qrTable.id, covers: 2, stewardId: steward.id });
    probe = await ok(a, `/orders/${probe.id}/items`, { version: probe.version, menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    const categoryInput = { outletId: outlet.id, groupId: categoryA.group_id, name: categoryA.name, department: categoryA.department, sortOrder: categoryA.sort_order };
    const itemAvailability = (expectedAvailable, available) => ({ outletId: outlet.id, changes: [{ itemId: itemB.id, expectedAvailable, available }] });
    try {
      await ok(a, `/settings/categories/${categoryA.id}`, { ...categoryInput, available: false }, 'PUT');
      await ok(a, '/settings/items/prices', itemAvailability(true, false), 'PUT');
      const publicMenu = await ok(null, `/qr/public/${token}`);
      assert.ok(!publicMenu.items.some(item => [itemA.id, itemB.id].includes(item.id)));
      assert.equal((await request(a, `/orders/${probe.id}/items`, { version: probe.version, menuItemId: itemA.id, quantity: 1 })).status, 422);
      assert.equal((await request(a, `/orders/${probe.id}/send`, { version: probe.version })).status, 409);
      for (const id of [itemA.id, itemB.id]) {
        const rejected = await request(null, '/qr/public/requests', { type: 'ORDER', items: [{ menuItemId: id, quantity: 1 }] }, 'POST', { Cookie: guestA.cookie });
        assert.equal(rejected.status, 409);
      }
      const master = await ok(a, '/catalog?outletId=' + outlet.id);
      assert.equal(master.categories.find(row => row.id === categoryA.id).available, false);
      assert.equal(master.items.find(row => row.id === itemA.id).available, true);
    } finally {
      await ok(a, `/settings/categories/${categoryA.id}`, { ...categoryInput, available: true }, 'PUT');
      await ok(a, '/settings/items/prices', itemAvailability(false, true), 'PUT');
      await ok(a, `/orders/${probe.id}/cancel`, { version: probe.version, reason: 'Availability test complete' });
    }
    assert.ok((await ok(null, `/qr/public/${token}`)).items.some(item => item.id === itemA.id));
    const firstRequest = await request(null, '/qr/public/requests', { type: 'ORDER', items: [
      { menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [], notes: '' },
    ] }, 'POST', { Cookie: guestA.cookie });
    assert.equal(firstRequest.status, 200, JSON.stringify(firstRequest.data));
    const secondRequest = await request(null, '/qr/public/requests', { type: 'ORDER', items: [
      { menuItemId: itemB.id, quantity: 2, variant: '', modifiers: [], notes: '' },
    ] }, 'POST', { Cookie: guestB.cookie });
    assert.equal(secondRequest.status, 200, JSON.stringify(secondRequest.data));
    const alerts = '/waiter/alerts?outletId=' + outlet.id;
    const phone = await login(testStore.slug, testStore.email, password);
    assert.equal((await request(null, alerts)).status, 401);
    denied(await request(b, alerts));
    denied(await request(cashier, alerts));
    assert.deepEqual(await ok(phone, '/waiter/device', { outletId: outlet.id, token: null }), { registered: false });
    assert.equal((await ok(phone, '/waiter/alerts?outletId=' + secondOutlet.id)).length, 0);
    assert.equal((await ok(phone, '/qr/requests?outletId=' + outlet.id + '&pendingOnly=true')).length, 2);
    assert.deepEqual((await ok(phone, alerts)).map(r => r.id).sort(), [firstRequest.data.id, secondRequest.data.id].sort());
    // Race two staff sessions on the same request and preserve separate alerts.
    const raceRequest = await request(null, '/qr/public/requests', { type:'ORDER', items:[{ menuItemId:itemA.id, quantity:1 }] }, 'POST', {Cookie:guestB.cookie});
    assert.equal(raceRequest.status, 200);
    const race = await Promise.all([phone, a].map(s => request(s, '/qr/requests/' + raceRequest.data.id, {action:'REJECT',reason:'Test duplicate handling'})));
    assert.deepEqual(race.map(r => r.status).sort(), [200,409]);
    assert.equal((await ok(phone, alerts)).length, 2);
    const [acceptedA, acceptedB] = await Promise.all([
      ok(a, `/qr/requests/${firstRequest.data.id}`, { action: 'ACCEPT', stewardId: steward.id }),
      ok(a, `/qr/requests/${secondRequest.data.id}`, { action: 'ACCEPT', stewardId: steward.id }),
    ]);
    assert.equal(acceptedB.orderId, acceptedA.orderId, 'a second guest at the same QR table joins the active order');
    assert.deepEqual(await ok(phone, alerts), []);
    assert.equal((await request(phone, '/qr/requests/' + firstRequest.data.id, {action:'ACCEPT',stewardId:steward.id})).status,409);

    let shared = await ok(a, `/orders/${acceptedA.orderId}`);
    assert.deepEqual(shared.items.map(line => line.menu_item_id).sort(), [itemA.id, itemB.id].sort());
    const firstContact = [
      { name: 'Guest A', phone: '6363145587' },
      { name: 'Guest B', phone: '9876501234' },
    ].find(contact => contact.name === shared.customer_name && contact.phone === shared.customer_phone);
    assert.ok(firstContact, 'the first accepted guest identity is preserved without being overwritten');
    const secondGuestHistory = await request(null, '/qr/public/requests', undefined, 'GET', { Cookie: guestB.cookie });
    assert.equal(secondGuestHistory.status, 200);
    assert.ok(secondGuestHistory.data.some(row => row.id === secondRequest.data.id));

    const billRequest = await request(null, '/qr/public/requests', { type: 'BILL', items: [] }, 'POST', { Cookie: guestB.cookie });
    assert.equal(billRequest.status, 200, JSON.stringify(billRequest.data));
    assert.deepEqual((await ok(phone, alerts)).map(row => row.request_type), ['BILL']);
    const acceptedBillRequest = await ok(a, `/qr/requests/${billRequest.data.id}`, { action: 'ACCEPT' });
    assert.equal(acceptedBillRequest.orderId, acceptedA.orderId, 'a guest who joined the order can request the shared table bill');

    shared = await ok(a, `/orders/${acceptedA.orderId}/send`, { version: shared.version });
    assert.deepEqual(await ok(phone, alerts), []);
    assert.ok((await ok(phone, '/waiter/tickets?outletId=' + outlet.id)).some(k => k.order_id===shared.id && k.printing));
    await ok(phone, '/auth/logout', {});
    assert.equal((await request(phone, alerts)).status,401);
    const foodLine = shared.items.find(line => line.menu_item_id === itemA.id);
    const drinksLine = shared.items.find(line => line.menu_item_id === itemB.id);
    shared = await ok(a, `/orders/${acceptedA.orderId}/bills`, { version: shared.version, groups: [
      { items: [{ itemId: foodLine.id, quantity: foodLine.quantity }] },
      { items: [{ itemId: drinksLine.id, quantity: drinksLine.quantity }] },
    ] });
    assert.equal(shared.bills.length, 2, 'the shared order can still be split into bills');
    const splitDetails = await Promise.all(shared.bills.map(bill => ok(a, `/bills/${bill.id}`)));
    assert.ok(splitDetails.every(bill => bill.order.customer_name === firstContact.name && bill.order.customer_phone === firstContact.phone),
      'all split bills retain the first guest as the billing contact');
    await ok(a, `/orders/${acceptedA.orderId}/cancel`, { version: shared.version, reason: 'Automated shared QR order verification finished' });
  });
  await t.test('fixed table QR downloads retain links, preserve legacy prints and respect disabled tables', async () => {
    const makeTable = name => ok(a, '/settings/tables', { outletId: outlet.id, name: name + suffix, section: 'Fixed QR', seats: 2 });
    const first = await makeTable('Fixed A ');
    const legacy = await makeTable('Fixed B ');
    const disabled = await makeTable('Fixed C ');
    const codes = await ok(a, '/qr/codes?outletId=' + outlet.id);
    const firstCode = codes.find(code => code.table_id === first.id);
    const legacyCode = codes.find(code => code.table_id === legacy.id);
    const disabledCode = codes.find(code => code.table_id === disabled.id);
    assert.ok(firstCode?.can_reprint && legacyCode?.can_reprint && disabledCode?.can_reprint, 'new tables get fixed QRs automatically');
    const bulkName = 'Fixed bulk ' + suffix;
    await ok(a, '/settings/tables/import/confirm', { outletId: secondOutlet.id, rows: [{ name: bulkName, section: 'Fixed QR', seats: 2 }] });
    const bulkCodes = await ok(a, '/qr/codes?outletId=' + secondOutlet.id);
    assert.ok(bulkCodes.some(code => code.table_name === bulkName && code.can_reprint), 'imported tables get fixed QRs automatically');
    const legacyUrl = (await ok(a, '/qr/codes/' + legacyCode.id + '/link')).url;
    const qrDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
    await qrDb.connect();
    try {
      await qrDb.query('begin');
      await qrDb.query("select set_config('app.tenant_id',$1,true)", [a.data.tenant.id]);
      await qrDb.query('update qr_public_links set token_ciphertext=null where tenant_id=$1 and qr_id=$2 and active', [a.data.tenant.id, legacyCode.id]);
      await qrDb.query('commit');
    } finally { await qrDb.end(); }
    await ok(a, '/qr/codes/' + disabledCode.id, undefined, 'DELETE');
    const download = () => ok(a, '/qr/codes/fixed', { outletId: outlet.id });
    const [one, two] = await Promise.all([download(), download()]);
    assert.deepEqual(one, two, 'concurrent downloads return identical links');
    assert.ok(one.disabled.includes(disabled.name));
    assert.ok(!one.tables.some(table => table.tableId === disabled.id));
    assert.ok(one.tables.some(row => row.tableId === table.id), 'tables created before QR was enabled receive a fixed link');
    const firstUrl = one.tables.find(table => table.tableId === first.id).url;
    const legacyNewUrl = one.tables.find(table => table.tableId === legacy.id).url;
    assert.equal(firstUrl, (await ok(a, '/qr/codes/' + firstCode.id + '/link')).url);
    assert.notEqual(legacyNewUrl, legacyUrl);
    for (const url of [firstUrl, legacyUrl, legacyNewUrl]) {
      const menu = await ok(null, '/qr/public/' + new URL(url).pathname.split('/').at(-1));
      assert.equal(menu.table_id, url === firstUrl ? first.id : legacy.id);
    }
    denied(await request(b, '/qr/codes/fixed', { outletId: outlet.id }));
  });
  await t.test('table QR enable restores the printed link without restoring replaced links', async () => {
    const table = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'QR enable ' + suffix, section: 'Fixed QR', seats: 2 });
    const findCode = async () => (await ok(a, '/qr/codes?outletId=' + outlet.id)).find(c => c.table_id === table.id);
    const code = await findCode();
    const original = (await ok(a, '/qr/codes/' + code.id + '/link')).url;
    const replacement = (await ok(a, '/qr/codes', { outletId: outlet.id, tableId: table.id })).url;
    const scan = url => request(null, '/qr/public/' + new URL(url).pathname.split('/').at(-1));
    assert.equal((await scan(replacement)).status, 200);
    denied(await scan(original), [404]);
    await ok(a, '/qr/codes/' + code.id, undefined, 'DELETE');
    assert.equal((await findCode()).link_active, false);
    denied(await scan(replacement), [404]);
    const pdf = await ok(a, '/qr/codes/fixed', { outletId: outlet.id });
    assert.ok(pdf.disabled.includes(table.name));
    denied(await request(b, '/qr/codes/' + code.id + '/enable', {}));
    await ok(a, '/qr/codes/' + code.id + '/enable', {});
    await ok(a, '/qr/codes/' + code.id + '/enable', {});
    assert.equal((await findCode()).link_active, true);
    assert.equal((await ok(a, '/qr/codes/' + code.id + '/link')).url, replacement);
    assert.equal((await scan(replacement)).status, 200);
    denied(await scan(original), [404]);
    const enabledPdf = await ok(a, '/qr/codes/fixed', { outletId: outlet.id });
    assert.equal(enabledPdf.tables.find(t => t.tableId === table.id).url, replacement);
    // Simulate a table disabled by the older implementation.
    await ok(a, '/qr/codes/' + code.id, undefined, 'DELETE');
    const legacyDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
    await legacyDb.connect();
    try {
      await legacyDb.query('begin');
      await legacyDb.query("select set_config('app.tenant_id',$1,true)", [a.data.tenant.id]);
      await legacyDb.query('update qr_public_links set active=false where tenant_id=$1 and qr_id=$2', [a.data.tenant.id, code.id]);
      await legacyDb.query('commit');
    } finally { await legacyDb.end(); }
    await ok(a, '/qr/codes/' + code.id + '/enable', {});
    assert.equal((await scan(replacement)).status, 200);
    denied(await scan(original), [404]);
  });
  await t.test('one item retains its selected category across POS, QR and group billing', async () => {
    const sharedItem = await ok(a, '/settings/items', {
      outletId: outlet.id, categoryId: categoryA.id, categoryIds: [categoryA.id, categoryB.id],
      name: 'Shared category item ' + suffix, description: '', price: 100, taxRate: 5,
      available: true, variants: [], modifiers: [],
    });
    const catalog = await ok(a, '/catalog?outletId=' + outlet.id);
    assert.deepEqual([...catalog.items.find(row => row.id === sharedItem.id).category_ids].sort(), [categoryA.id, categoryB.id].sort());
    const sharedTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Shared categories ' + suffix, section: 'Dining', seats: 4 });
    let order = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: sharedTable.id, covers: 2 });
    for (const categoryId of [categoryA.id, categoryB.id]) {
      order = await ok(a, `/orders/${order.id}/items`, { version: order.version, menuItemId: sharedItem.id, categoryId, quantity: 1 });
    }
    assert.deepEqual(order.items.map(line => line.category_id).sort(), [categoryA.id, categoryB.id].sort());
    order = await ok(a, `/orders/${order.id}/send`, { version: order.version });
    const groups = order.items.map(line => ({ items: [{ itemId: line.id, quantity: line.quantity }] }));
    order = await ok(a, `/orders/${order.id}/bills`, { version: order.version, groups });
    assert.equal(order.bills.length, 2);
    await ok(a, `/orders/${order.id}/cancel`, { version: order.version, reason: 'Shared category test complete' });

    const qrTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Shared category QR ' + suffix, section: 'Dining', seats: 4 });
    const code = await ok(a, '/qr/codes', { outletId: outlet.id, tableId: qrTable.id });
    const token = new URL(code.url).pathname.split('/').at(-1);
    const publicMenu = await ok(null, `/qr/public/${token}`);
    assert.deepEqual(publicMenu.items.filter(row => row.id === sharedItem.id).map(row => row.category_id).sort(), [categoryA.id, categoryB.id].sort());
    const login = await request(null, `/qr/public/${token}/session`, { name: 'Category guest', mobile: '9876504321' });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().find(value => value.startsWith('pos_qr_guest='))?.split(';')[0];
    assert.ok(cookie);
    const submitted = await request(null, '/qr/public/requests', { type: 'ORDER', items: [{ menuItemId: sharedItem.id, categoryId: categoryB.id, quantity: 2 }] }, 'POST', { Cookie: cookie });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    const branchId = catalog.outlet.branch_id;
    const steward = await ok(a, '/settings/stewards', { branchId, name: 'Category waiter ' + suffix, active: true });
    const accepted = await ok(a, `/qr/requests/${submitted.data.id}`, { action: 'ACCEPT', stewardId: steward.id });
    const qrOrder = await ok(a, `/orders/${accepted.orderId}`);
    assert.equal(qrOrder.items[0].category_id, categoryB.id);
    const nextTable=await ok(a,'/settings/tables',{outletId:outlet.id,name:'QR transfer',seats:2});
    const qrMove='/orders/'+qrOrder.id+'/transfer-items';
    let moved=await ok(a,qrMove,{version:qrOrder.version,tableId:nextTable.id,reason:'Guest relocated',items:[{itemId:qrOrder.items[0].id,quantity:1}]});
    const rest=await ok(a,'/orders/'+qrOrder.id);
    assert.equal(rest.items[0].quantity,1);
    assert.equal(moved.items[0].qr_request_line_id,qrOrder.items[0].qr_request_line_id);
    moved=await ok(a,qrMove,{version:rest.version,tableId:nextTable.id,destinationOrderId:moved.id,destinationVersion:moved.version,reason:'Second guest relocated',items:[{itemId:rest.items[0].id,quantity:1}]});
    assert.equal(moved.items.length,2);
    assert.equal(moved.items[0].qr_request_line_id,qrOrder.items[0].qr_request_line_id);
    assert.equal((await ok(a,'/orders/'+qrOrder.id)).status,'CANCELLED');
    await ok(a, '/orders/'+moved.id+'/cancel', { version: moved.version, reason: 'Shared category QR test complete' });
  });
  await t.test('transfer, kitchen cancellation and unpaid bill modification preserve history', async () => {
    const target = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'T2', section: 'Dining', seats: 4 });
    let other = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 2, notes: '', customerName: '' });
    other = await ok(a, `/orders/${other.id}/transfer`, { version: other.version, tableId: target.id, reason: 'Guest requested a different table' });
    assert.equal(other.table_id, target.id);
    other = await ok(a, `/orders/${other.id}/items`, { version: other.version, menuItemId: itemA.id, quantity: 1, variant: 'Large', modifiers: ['Extra rice'], notes: 'Separate preparation' });
    assert.equal(Number(other.subtotal), 170);
    other = await ok(a, `/orders/${other.id}/send`, { version: other.version });
    const kot = other.kots[0];
    await ok(a, `/kots/${kot.id}/status`, { status: 'PREPARING' });
    await ok(a, `/kots/${kot.id}/status`, { status: 'READY' });
    await ok(a, `/kots/${kot.id}/reprint`, { reason: 'Kitchen needs an additional copy' });
    denied(await request(cashier, `/kots/${kot.id}/cancel`, { reason: 'Unauthorized cancellation' }), [403]);
    await ok(a, `/kots/${kot.id}/cancel`, { reason: 'Guest changed this selection' });
    const cancelledJobs = await ok(a, `/printing/jobs?outletId=${outlet.id}`);
    const staleTicket = cancelledJobs.find(j => j.reference_id === kot.id && j.document_type === 'KOT' && !j.original_job_id);
    assert.equal(staleTicket.status, 'FAILED');
    denied(await request(a, `/printing/jobs/${staleTicket.id}/retry`, { reason: 'I acknowledge duplicate output' }), [409]);
    other = await ok(a, `/orders/${other.id}`);
    assert.equal(Number(other.subtotal), 0);
    assert.equal(other.status, 'CANCELLED');
    const released = await ok(a, '/catalog?outletId=' + outlet.id);
    assert.equal(released.tables.find(entry => entry.id === target.id).active_order_id, null);
    other = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: target.id, covers: 2, notes: '', customerName: '' });
    other = await ok(a, `/orders/${other.id}/items`, { version: other.version, menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    other = await ok(a, `/orders/${other.id}/send`, { version: other.version });
    other = await ok(a, `/orders/${other.id}/bills`, { version: other.version });
    let invoice = await ok(a, `/bills/${other.bills.find(x => x.status !== 'CANCELLED').id}`);
    const limitedEmail = 'bill-limited-' + suffix + '@saffron.test';
    const limitedUser = await ok(a, '/settings/users', { name: 'Bill limited', email: limitedEmail, password, role: 'MANAGER', outletIds: [outlet.id], permissions: ['BILL', 'CANCEL', 'DISCOUNT', 'ORDER'] });
    const limited = await login(testStore.slug, limitedEmail, password);
    const limitedAttempt = await request(limited, `/bills/${invoice.id}/modify`, { version: invoice.version, reason: 'Attempt without bill edit grant', discount: 10 }, 'POST');
    assert.equal(limitedAttempt.status, 403, `bill and discount access alone must not authorize editing an issued bill: ${JSON.stringify(limitedAttempt.data)}`);
    await ok(a, `/settings/users/${limitedUser.id}`, { name: 'Bill limited', email: limitedEmail, role: 'MANAGER', active: true, outletIds: [outlet.id], permissions: ['BILL', 'BILL_MODIFY', 'CANCEL', 'DISCOUNT', 'ORDER'], discountLimitType: 'AMOUNT', discountLimitValue: 20 }, 'PUT');
    const editor = await login(testStore.slug, limitedEmail, password);
    assert.ok(editor.data.user.permissions.includes('BILL_MODIFY'), 'owner-granted bill edit permission is returned to the login');
    invoice = await ok(editor, `/bills/${invoice.id}/modify`, { version: invoice.version, reason: 'Manager approved guest discount', discount: 10 });
    assert.equal(Number(invoice.total), 94.5);
    await ok(a, `/bills/${invoice.id}/cancel`, { version: invoice.version, reason: 'Guest cancelled before payment' });
    other = await ok(a, `/orders/${other.id}`);
    assert.equal(other.status, 'OPEN');
    await ok(a, `/orders/${other.id}/cancel`, { version: other.version, reason: 'Close unpaid cancelled test session' });
    const history = await ok(a, `/orders/${other.id}`);
    assert.equal(history.status, 'CANCELLED');
    assert.ok(history.bills.some(x => x.status === 'CANCELLED'));
  });
  await t.test('simultaneous table creation permits exactly one open order', async () => {
    const fresh = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Concurrent', section: 'Dining', seats: 2 });
    const body = { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: fresh.id, covers: 1, notes: '', customerName: '' };
    const results = await Promise.all([request(a, '/orders', body), request(a, '/orders', body)]);
    assert.ok(results.every(r => r.status >= 200 && r.status < 300), JSON.stringify(results.map(r => ({ status: r.status, data: r.data }))));
    const created = results[0].data;
    assert.equal(results[1].data.id, created.id, 'concurrent opens of an empty waiter table must reuse the same draft');
    assert.equal(created.status, 'DRAFT');
    const adds = await Promise.all([1, 2].map(() => ok(a, `/orders/${created.id}/items`, {
      version: created.version, menuItemId: itemA.id, quantity: 1,
    })));
    assert.ok(adds.every(order => order.id === created.id));
    const resumed = await ok(a, '/orders', { ...body, newTableOrder: true });
    assert.equal(resumed.id, created.id, 'legacy start-new flag must not create a parallel order');
    const current = await ok(a, `/orders/${created.id}`);
    assert.equal(current.items.length, 2, 'concurrent additions both remain on the shared order');
    const sends = await Promise.all([1, 2].map(() => request(a, `/orders/${created.id}/send`, { version: current.version })));
    assert.deepEqual(sends.map(r => r.status).sort(), [200, 409], 'only one simultaneous KOT send succeeds');
    const sent = await ok(a, `/orders/${created.id}`);
    const bills = await Promise.all([1, 2].map(() => request(a, `/orders/${created.id}/bills`, { version: sent.version })));
    assert.deepEqual(bills.map(r => r.status).sort(), [200, 409], 'only one simultaneous bill creation succeeds');
    const billed = await ok(a, `/orders/${created.id}`);
    assert.equal(billed.bills.length, 1);
    denied(await request(a, `/orders/${created.id}/items`, { version: billed.version, menuItemId: itemA.id, quantity: 1 }), [409]);
    await ok(a, `/orders/${created.id}/cancel`, { version: billed.version, reason: 'Concurrency verification finished' });
  });
  await t.test('reports/export are real, tenant scoped and restricted to assigned outlets', async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const query = `outletId=${outlet.id}&from=${today}&to=${today}`;
    const dashboard = await ok(a, `/dashboard?${query}`);
    assert.equal(Number(dashboard.sales), 283.5);
    assert.equal(Number(dashboard.billCount), 2);
    const branchId = (await ok(a, '/catalog?outletId=' + outlet.id)).outlet.branch_id;
    const tableOptions = await ok(a, `/reports/table-bills/tables?branchId=${branchId}&outletId=${outlet.id}`);
    assert.ok(tableOptions.some(row => row.table_id === table.id && row.table_name === 'T1'));
    const tableReport = await ok(a, `/reports/table-bills/data?branchId=${branchId}&outletId=${outlet.id}&tableId=${table.id}&from=${today}&to=${today}&fromTime=00:00&toTime=23:59&size=200`);
    assert.equal(tableReport.totalElements, 2, 'table report includes every non-cancelled bill created on the selected table');
    assert.equal(Number(tableReport.totals.row_count), 2);
    assert.ok(tableReport.rows.every(row => row.table_name === 'T1' && row.table_section === 'Dining' && row.items.length));
    assert.ok(tableReport.rows.some(row => row.payments.some(payment => payment.method === 'CASH')));
    for (const report of ['daily-sales','item-sales','category-sales','group-sales','branch-sales','outlet-sales','payment-details','chance-sheet','round-off','service-charges','kot-register','nc-kots','nc-department-totals','kot-cancellations','bill-reprints','open-bills','bill-cancellations','bill-modifications','table-activity','item-transfers','tax-settlement']) {
      const empty = await ok(a, `/reports/${report}?branchId=${branchId}&from=${today}&to=${today}&search=NoMatch%25_999`);
      assert.equal(empty.totalElements, 0, report);
      assert.equal(empty.totals.row_count, 0);
      for (const summary of ['paymentModes','outletSummary','paymentSummary']) assert.equal(empty[summary]?.length ?? 0, 0);
    }
    const cashTable = await ok(a, `/reports/table-bills/data?${query}&branchId=${branchId}&tableId=${table.id}&search=cAsH&size=1`);
    assert.equal(cashTable.totalElements, tableReport.rows.filter(row => row.payments.some(payment => payment.method === 'CASH')).length);
    const cashSheet = await ok(a, `/reports/chance-sheet?${query}&search=${tableReport.rows[0].bill_number}`);
    assert.equal(cashSheet.totalElements, 1);
    assert.equal(Number(cashSheet.outletSummary[0].grand), Number(tableReport.rows[0].total));
    assert.equal(Math.round(cashSheet.paymentSummary.reduce((sum, row) => sum + Number(row.total), 0) * 100), Math.round(Number(tableReport.rows[0].total) * 100));
    const searchableBills = await ok(a, `/reports/bill-reprints?${query}&search=${encodeURIComponent(tableReport.rows[0].bill_number)}&size=200`);
    assert.equal(searchableBills.totalElements, 1, 'all-bills report search matches a bill number');
    assert.equal(searchableBills.rows[0].bill_number, tableReport.rows[0].bill_number);
    const latestTableBill = tableReport.rows[0];
    const billMinute = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Calcutta', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(latestTableBill.created_at));
    const sameMinute = await ok(a, `/reports/table-bills/data?branchId=${branchId}&outletId=${outlet.id}&tableId=${table.id}&from=${today}&to=${today}&fromTime=${billMinute}&toTime=${billMinute}&size=200`);
    assert.ok(sameMinute.rows.some(row => row.id === latestTableBill.id), 'selected time includes the full ending minute');
    const otherTenantTableReport = await ok(b, `/reports/table-bills/data?tableId=${table.id}&from=${today}&to=${today}&fromTime=00:00&toTime=23:59&size=200`);
    assert.equal(otherTenantTableReport.totalElements, 0, 'a table id from another tenant reveals no bills');
    const badTableTime = await request(a, `/reports/table-bills/data?branchId=${branchId}&tableId=${table.id}&from=${today}&to=${today}&fromTime=18:00&toTime=09:00`);
    assert.equal(badTableTime.status, 400, 'inverted time ranges are rejected');
    for (const type of ['daily-sales','item-sales','category-sales','outlet-sales','payments','payment-details','chance-sheet','round-off','service-charges','kot-register','nc-kots','kot-cancellations','bill-reprints','bill-cancellations','bill-modifications','table-activity','item-transfers','tax-settlement']) {
      const report = await ok(a, `/reports/${type}?${query}&page=0&size=10`);
      assert.ok(Array.isArray(report.rows), `${type} rows`);
      assert.ok(Number.isFinite(Number(report.totalElements)), `${type} pagination`);
      denied(await request(b, `/reports/${type}?${query}`));
    }
    const detail = await ok(a, '/reports/payment-details?' + query + '&size=200');
    assert.equal(detail.rows.length, 3);
    assert.deepEqual(detail.rows.map(row => row.method).sort(), ['CARD','CASH','UPI']);
    assert.equal(Number(detail.totals.amount),283.5);
    assert.equal(Number(detail.paymentModes.find(row => row.method === 'CASH').total),50);
    assert.ok(detail.rows.some(row => row.method === 'CARD' && row.reference === 'receipt-card-' + suffix && row.bill_number));
    assert.ok(detail.rows.every(row => row.settled_at && row.order_number && row.table_name));
    for (const mode of detail.paymentModes) {
      const amounts=detail.rows.filter(row => row.method===mode.method);
      assert.equal(Number(mode.total), amounts.reduce((sum,row)=>sum+Number(row.amount),0));
      assert.equal(Number(mode.payment_count),amounts.length);
    }
    assert.equal(Number(dashboard.subtotal)-Number(dashboard.discount)+Number(dashboard.tax),283.5);
    assert.deepEqual(dashboard.payments, detail.paymentModes);
    const paymentExport = await request(a, '/reports/payment-details/export?' + query);
    assert.equal(paymentExport.status,200);
    assert.ok(paymentExport.data.includes('receipt-card-' + suffix));
    const kotExport = await request(a, '/reports/kot-register/export?' + query);
    assert.equal(kotExport.status,200);
    assert.match(kotExport.data,/name: Test/);
    assert.ok(!kotExport.data.includes('[{'));
    const outletReport = await ok(a, `/reports/outlet-sales?branchId=${branchId}&from=${today}&to=${today}&size=200`);
    assert.equal(Number(outletReport.rows.find(row => row.outlet_id === outlet.id).total), 283.5);
    assert.equal(Number(outletReport.rows.find(row => row.outlet_id === secondOutlet.id).total), 0);
    assert.ok(!outletReport.rows.some(row => row.outlet_id === b.data.outlets[0].id));
    const selectedChance = await ok(a, '/reports/chance-sheet?' + query + '&size=200');
    assert.equal(selectedChance.outletSummary.length, 1);
    assert.equal(selectedChance.outletSummary[0].name, outlet.name);
    assert.ok(selectedChance.rows.every(row => row.outlet === outlet.name));
    assert.ok(selectedChance.paymentSummary.some(row => row.method === 'CASH'));
    const branchChance = await ok(a, `/reports/chance-sheet?branchId=${branchId}&from=${today}&to=${today}&size=200`);
    assert.ok(branchChance.outletSummary.some(row => row.name === outlet.name));
    assert.ok(branchChance.outletSummary.some(row => row.name === secondOutlet.name));
    assert.ok(branchChance.outletSummary.every(row => row.name !== b.data.outlets[0].name));
    const accountantEmail = 'accountant-' + suffix + '@saffron.test';
    await ok(a, '/settings/users', { name: 'Verification accountant', email: accountantEmail, password, role: 'ACCOUNTANT', outletIds: [outlet.id] });
    const accountant = await login(testStore.slug, accountantEmail, password);
    const restricted = await ok(accountant, '/reports/outlet-sales?' + query);
    assert.deepEqual(restricted.rows.map(row => row.outlet_id), [outlet.id]);
    denied(await request(accountant, `/reports/chance-sheet?branchId=ALL&from=${today}&to=${today}`), [403]);
    const csv = await request(a, `/reports/daily-sales/export?${query}`);
    assert.equal(csv.status, 200); assert.match(csv.headers.get('content-type'), /csv/);
    denied(await request(b, `/reports/daily-sales/export?${query}`));
    denied(await request(cashier, `/reports/daily-sales?${query}`), [403]);
  });
  await t.test('item transfer preserves sent and unsent quantities, rejects stale moves and reconciles reports', async () => {
    const makeTable=name=>ok(a,'/settings/tables',{outletId:outlet.id,name,section:'Dining',seats:4});
    const src=await makeTable('Move A'), dest=await makeTable('Move B');
    let o=await ok(a,'/orders',{outletId:outlet.id,serviceMode:'DINE_IN',tableId:src.id,covers:2});
    const path='/orders/'+o.id, move=path+'/transfer-items';
    const movements='/inventory/movements?branchId='+(await ok(a,'/catalog?outletId='+outlet.id)).outlet.branch_id;
    const inventoryBefore=await ok(a,movements);
    o=await ok(a,path+'/items',{version:o.version,menuItemId:itemA.id,quantity:3,variant:'Large',modifiers:['Extra rice'],notes:'Separate preparation'});
    o=await ok(a,path+'/send',{version:o.version});
    const kot=o.kots[0], first=o.items[0].id;
    o=await ok(a,path+'/items',{version:o.version,menuItemId:itemA.id,quantity:2,notes:'Later'});
    const second=o.items.find(i=>i.id!==first).id;
    const body={version:o.version,tableId:dest.id,reason:'Guests moved seats',items:[{itemId:first,quantity:1}],printSlip:true};
    denied(await request(cashier,move,body),[403]);
    denied(await request(a,move,{...body,tableId:src.id}),[422]);
    denied(await request(a,move,{...body,items:[{itemId:first,quantity:4}]}),[409]);
    const key={'Idempotency-Key':crypto.randomUUID()};
    let d=await ok(a,move,body,'POST',key);
    assert.equal((await ok(a,move,body,'POST',key)).id,d.id);
    assert.equal(d.kots[0].id,kot.id);
    assert.equal(d.items[0].sent_quantity,1);
    assert.equal(d.items[0].variant,'Large');
    assert.equal(d.items[0].notes,'Separate preparation');
    assert.equal(Number(d.subtotal),170);
    const jobs=(await ok(a,'/printing/jobs?outletId='+outlet.id)).filter(j=>j.reference_id===kot.id);
    assert.equal(jobs.filter(j=>!j.original_job_id).length,1);
    assert.equal(jobs.length,2);
    const slip=jobs.find(j=>j.original_job_id).payload;
    assert.match(slip.title,/ITEM TRANSFER/);
    assert.equal(slip.lines[0].categoryId,itemA.category_id);
    assert.match(slip.notes,/DO NOT PREPARE AGAIN/);
    denied(await request(a,move,body),[409]);
    denied(await request(a,'/kots/'+kot.id+'/cancel',{reason:'Shared ticket must be protected'}),[409]);
    o=await ok(a,path);
    assert.equal(o.items.find(i=>i.id===first).quantity,2);
    const merge={...body,version:o.version,destinationOrderId:d.id,destinationVersion:d.version,items:[{itemId:second,quantity:2}],printSlip:false};
    denied(await request(a,move,{...merge,destinationVersion:d.version+1}),[409]);
    const email='moving-'+suffix+'@saffron.test';
    await ok(a,'/settings/users',{name:'Item transfer waiter',email,password,role:'WAITER',outletIds:[outlet.id],permissions:['ORDER','TRANSFER_ITEMS']});
    const waiter=await login(testStore.slug,email,password);
    denied(await request(waiter,path+'/transfer',{version:o.version,tableId:dest.id,reason:'Item permission only'}),[403]);
    const attempts=await Promise.all([request(waiter,move,merge),request(waiter,move,merge)]);
    assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
    d=await ok(a,'/orders/'+d.id);
    assert.equal(d.items.find(i=>i.id===second).sent_quantity,0);
    o=await ok(a,path);
    const day=new Date(Date.now()+19800000).toISOString().slice(0,10);
    const report=await ok(a,'/reports/item-transfers?outletId='+outlet.id+'&from='+day+'&to='+day);
    assert.equal(report.rows.filter(r=>r.from_table===src.name).length,2);
    assert.ok(report.rows.some(r=>r.staff_name==='Item transfer waiter' && Number(r.quantity)===2));
    const tickets=await ok(waiter,'/waiter/tickets?outletId='+outlet.id);
    assert.deepEqual(tickets.filter(t=>t.id===kot.id).map(t=>t.order_id).sort(),[o.id,d.id].sort());
    assert.equal((await request(a,'/reports/item-transfers/export?outletId='+outlet.id+'&from='+day+'&to='+day)).status,200);
    assert.deepEqual((await ok(a,movements)).rows,inventoryBefore.rows);
    denied(await request(a,'/kots/'+kot.id+'/void-items',{version:d.version,orderId:o.id,orderItemIds:[d.items[0].id],reason:'Stale order selection',quantity:1}),[409]);
    await ok(a,path+'/cancel',{version:o.version,reason:'Close source only'});
    d=await ok(a,'/orders/'+d.id);
    assert.notEqual(d.kots[0].status,'CANCELLED');
    d=await ok(a,'/orders/'+d.id+'/send',{version:d.version});
    assert.equal(d.kots.length,2);
    d=await ok(a,'/orders/'+d.id+'/bills',{version:d.version});
    denied(await request(a,'/orders/'+d.id+'/transfer-items',{...body,version:d.version,tableId:src.id}),[409]);
    const dashboard='/dashboard?outletId='+outlet.id+'&from='+day+'&to='+day;
    const before=await ok(a,dashboard);
    const bill=d.bills[0];
    assert.equal(Number(bill.total),388.5);
    const paid=await ok(a,'/bills/'+bill.id+'/settle',{version:bill.version,cashTendered:Number(bill.total),payments:[{method:'CASH',amount:Number(bill.total)}]});
    assert.equal(paid.status,'PAID');
    assert.equal((await ok(a,'/orders/'+d.id)).status,'SETTLED');
    const after=await ok(a,dashboard);
    assert.equal(Number(after.sales)-Number(before.sales),388.5);
    assert.equal(Number(after.billCount)-Number(before.billCount),1);
  });

  await t.test('owner bill-rounding setting snapshots totals, receipts and round-off reports', async () => {
    const billItem = await ok(a, '/settings/items', { outletId: outlet.id, categoryId: categoryA.id,
      name: 'Rounding verification ' + suffix, description: '', price: 99.99, taxRate: 5,
      available: true, variants: [], modifiers: [] });
    const roundingTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Rounding ' + suffix, section: 'Dining', seats: 2 });
    const business = await ok(a, '/settings');
    const businessBody = { name: business.tenant.name, receiptAddress: business.tenant.receipt_address || '',
      taxNumber: business.tenant.tax_number || '', phone: business.tenant.phone || '',
      receiptFooter: business.tenant.receipt_footer || '', roundOffEnabled: true };
    await ok(a, '/settings/business', businessBody, 'PATCH');
    let rounded = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: roundingTable.id, covers: 1, notes: '', customerName: '' });
    rounded = await ok(a, `/orders/${rounded.id}/items`, { version: rounded.version, menuItemId: billItem.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    rounded = await ok(a, `/orders/${rounded.id}/send`, { version: rounded.version });
    rounded = await ok(a, `/orders/${rounded.id}/bills`, { version: rounded.version });
    let bill = await ok(a, `/bills/${rounded.bills[0].id}`);
    assert.equal(Number(bill.total), 105);
    assert.equal(Number(bill.round_off_amount), 0.01);
    assert.equal(bill.rounding_enabled, true);
    const jobs = await ok(a, `/printing/jobs?outletId=${outlet.id}`);
    const preview = jobs.find(job => job.reference_id === bill.id && job.document_type === 'BILL_PREVIEW');
    assert.equal(Number(preview?.payload?.rounding), 0.01, 'bill preview print payload contains the saved adjustment');
    const revise = { discountType: 'AMOUNT', extraCharges: [] };
    bill = await ok(a, '/bills/' + bill.id + '/save-and-reprint', { ...revise, version: bill.version, discountValue: 10, expectedTotal: 94 });
    assert.equal(Number(bill.round_off_amount), -0.49);
    const revised = (await ok(a, '/printing/jobs?outletId=' + outlet.id)).find(job => bill.bill_preview_print_job_ids.includes(job.id));
    assert.equal(revised.payload.paymentQrPayload, 'upi://pay?pa=qa@bank&am=94.00&cu=INR');
    assert.equal(Number(revised.payload.rounding), -0.49);
    bill = await ok(a, '/bills/' + bill.id + '/save-and-reprint', { ...revise, version: bill.version, discountValue: 0, expectedTotal: 105 });
    await ok(a, `/bills/${bill.id}/settle`, { version: bill.version, cashTendered: 105, payments: [{ method: 'CASH', amount: 105, reference: '' }] });
    bill = await ok(a, `/bills/${bill.id}`);
    assert.equal(Number(bill.receipt.rounding), 0.01, 'settlement receipt retains the saved adjustment');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const report = await ok(a, `/reports/round-off?outletId=${outlet.id}&from=${today}&to=${today}&size=200`);
    const row = report.rows.find(item => item.bill_number === bill.bill_number);
    assert.ok(row, 'round-off report includes the rounded bill');
    assert.equal(Number(row.before_rounding), 104.99);
    assert.equal(Number(row.rounding), 0.01);
    assert.equal(Number(row.grand), 105);
    assert.equal(Number(report.totals.rounding), 0.01);
    await ok(a, '/settings/business', { ...businessBody, roundOffEnabled: false }, 'PATCH');
  });
  await t.test('percentage service charges snapshot accurately in unpaid and settled bill print payloads', async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const charge = await ok(a, '/settings/bill-charges', {
      outletId: outlet.id, name: 'Charge verification ' + suffix, rate: 20, active: true,
    });
    const pricedItem = await ok(a, '/settings/items', { outletId: outlet.id, categoryId: categoryA.id,
      name: 'Charge verification item ' + suffix, description: '', price: 100, taxRate: 5,
      available: true, variants: [], modifiers: [] });
    const chargeTable = await ok(a, '/settings/tables', { outletId: outlet.id,
      name: 'Charge verification ' + suffix, section: 'Dining', seats: 2 });
    let order = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN',
      tableId: chargeTable.id, covers: 1, notes: '', customerName: '' });
    order = await ok(a, `/orders/${order.id}/items`, { version: order.version,
      menuItemId: pricedItem.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    order = await ok(a, `/orders/${order.id}/send`, { version: order.version });
    order = await ok(a, `/orders/${order.id}/bills`, { version: order.version,
      discountType: 'AMOUNT', discountValue: 10, extraCharges: [{ masterId: charge.id }] });
    let bill = await ok(a, `/bills/${order.bills[0].id}`);
    assert.equal(bill.extra_charges?.[0]?.name, charge.name);
    assert.equal(Number(bill.extra_charges?.[0]?.rate), 20);
    assert.equal(Number(bill.extra_charges?.[0]?.amount), 18, 'percentage is calculated after discount and before tax');
    assert.equal(Number(bill.subtotal), 118, 'bill subtotal includes the service charge');
    assert.equal(Number(bill.tax), 4.5, 'tax applies to discounted menu items, not the service charge');
    assert.equal(Number(bill.tax_breakdown?.[0]?.componentRate), 2.5);
    assert.equal(Number(bill.tax_breakdown?.[0]?.cgst), 2.25);
    assert.equal(Number(bill.tax_breakdown?.[0]?.sgst), 2.25);
    assert.equal(Number(bill.total), 112.5, 'bill total is item amount after discount, item tax, and service charge');

    let jobs = await ok(a, `/printing/jobs?outletId=${outlet.id}`);
    const unpaidPreview = jobs.find(job => job.reference_id === bill.id && job.document_type === 'BILL_PREVIEW');
    assert.equal(unpaidPreview?.payload?.extraCharges?.[0]?.name, charge.name,
      'unpaid bill print payload includes the named service charge');
    assert.equal(Number(unpaidPreview?.payload?.extraCharges?.[0]?.rate), 20);
    assert.equal(Number(unpaidPreview?.payload?.total), 112.5);
    assert.equal(Number(unpaidPreview?.payload?.taxBreakdown?.[0]?.cgst), 2.25);
    assert.equal(Number(unpaidPreview?.payload?.taxBreakdown?.[0]?.sgst), 2.25);

    await ok(a, `/settings/bill-charges/${charge.id}`, {
      outletId: outlet.id, name: charge.name, rate: 30, active: true,
    }, 'PUT');

    await ok(a, `/bills/${bill.id}/settle`, { version: bill.version,
      cashTendered: 112.5, payments: [{ method: 'CASH', amount: 112.5, reference: '' }],
      discountType: 'AMOUNT', discountValue: 10, extraCharges: [{ masterId: charge.id }] });
    bill = await ok(a, `/bills/${bill.id}`);
    assert.equal(Number(bill.balance_due), 0);
    assert.equal(bill.extra_charges?.[0]?.name, charge.name);
    assert.equal(Number(bill.receipt?.extraCharges?.[0]?.rate), 20,
      'settled bill detail retains the service-charge rate in its receipt snapshot');
    jobs = await ok(a, `/printing/jobs?outletId=${outlet.id}`);
    const settledReceipt = jobs.find(job => job.reference_id === bill.id && job.document_type === 'BILL');
    assert.equal(settledReceipt?.payload?.extraCharges?.[0]?.name, charge.name,
      'settled receipt print payload includes the named service charge');
    assert.equal(Number(settledReceipt?.payload?.extraCharges?.[0]?.rate), 20);
    assert.equal(Number(settledReceipt?.payload?.total), 112.5);
    assert.equal(Number(settledReceipt?.payload?.taxBreakdown?.[0]?.cgst), 2.25);
    assert.equal(Number(settledReceipt?.payload?.taxBreakdown?.[0]?.sgst), 2.25);
    const taxReport = await ok(a, `/reports/tax-settlement?outletId=${outlet.id}&from=${today}&to=${today}&size=200`);
    assert.equal(Math.round((Number(taxReport.totals.cgst) + Number(taxReport.totals.sgst)) * 100), Math.round(Number(taxReport.totals.tax) * 100));
    assert.ok(taxReport.rows.some(row => Number(row.tax_rate) === 5 && Number(row.cgst) > 0));
    const serviceReport = await ok(a, `/reports/service-charges?outletId=${outlet.id}&from=${today}&to=${today}&size=200`);
    const serviceRow = serviceReport.rows.find(row => row.bill_number === bill.bill_number);
    assert.equal(serviceRow?.service_charge, charge.name);
    assert.equal(Number(serviceRow?.rate), 20);
    assert.equal(Number(serviceRow?.amount), 18);
  });
  await t.test('group-wise bills apply service-charge percentages to each group bill', async () => {
    const charge = await ok(a, '/settings/bill-charges', {
      outletId: outlet.id, name: 'Group service ' + suffix, rate: 10, active: true,
    });
    const groupTable = await ok(a, '/settings/tables', { outletId: outlet.id,
      name: 'Group service ' + suffix, section: 'Dining', seats: 2 });
    let groupOrder = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN',
      tableId: groupTable.id, covers: 1, notes: '', customerName: '' });
    groupOrder = await ok(a, `/orders/${groupOrder.id}/items`, { version: groupOrder.version,
      menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    const firstItemId = groupOrder.items.find(line => line.menu_item_id === itemA.id).id;
    groupOrder = await ok(a, `/orders/${groupOrder.id}/items`, { version: groupOrder.version,
      menuItemId: itemB.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    const secondItemId = groupOrder.items.find(line => line.menu_item_id === itemB.id).id;
    groupOrder = await ok(a, `/orders/${groupOrder.id}/send`, { version: groupOrder.version });
    groupOrder = await ok(a, `/orders/${groupOrder.id}/bills`, { version: groupOrder.version,
      groups: [{ items: [{ itemId: firstItemId, quantity: 1 }] }, { items: [{ itemId: secondItemId, quantity: 1 }] }],
      discountType: 'AMOUNT', discountValue: 0, extraCharges: [{ masterId: charge.id }] });
    assert.equal(groupOrder.bills.length, 2);
    const groupBills = await Promise.all(groupOrder.bills.map(row => ok(a, `/bills/${row.id}`)));
    const firstBill = groupBills.find(bill => bill.items.some(line => line.menu_item_id === itemA.id));
    const secondBill = groupBills.find(bill => bill.items.some(line => line.menu_item_id === itemB.id));
    assert.equal(Number(firstBill.extra_charges[0].amount), 10);
    assert.equal(Number(secondBill.extra_charges[0].amount), 8);
    const groupBillPreviews = await ok(a, `/printing/jobs?outletId=${outlet.id}`);
    for (const bill of [firstBill, secondBill]) {
      const preview = groupBillPreviews.find(job => job.reference_id === bill.id && job.document_type === 'BILL_PREVIEW');
      assert.equal(Number(preview?.payload?.extraCharges?.[0]?.amount), Number(bill.extra_charges[0].amount),
        'each group bill print preview carries its own service-charge amount');
      assert.equal(Number(preview?.payload?.total), Number(bill.total),
        'each group bill print preview carries its own total');
    }
    const adjusted = await ok(a, '/bills/' + firstBill.id + '/save-and-reprint', {
      version: firstBill.version, discountType: 'AMOUNT', discountValue: 0, extraCharges: [], expectedTotal: Number(firstBill.total) - 10 });
    assert.deepEqual(adjusted.extra_charges, []);
    assert.equal(Number(adjusted.tax), Number(firstBill.tax));
    assert.deepEqual((await ok(a, '/bills/' + secondBill.id)).extra_charges, secondBill.extra_charges);
  });

  await t.test('save and reprint reprices only the selected split, replaces old jobs and keeps the table open', async () => {
    const charge = await ok(a, '/settings/bill-charges', { outletId: outlet.id, name: 'Reprint fee ' + suffix, rate: 7.5, active: true });
    const extraCharges = [{ masterId: charge.id }];
    const seat = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Reprint ' + suffix, section: 'Dining', seats: 2 });
    const dish = await ok(a, '/settings/items', { outletId: outlet.id, categoryId: categoryA.id,
      name: 'Reprint test ' + suffix, price: 100, taxRate: 5, description: '', available: true, variants: [], modifiers: [] });
    let tab = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: seat.id, covers: 1 });
    tab = await ok(a, '/orders/' + tab.id + '/items', { version: tab.version, menuItemId: dish.id, quantity: 2 });
    tab = await ok(a, '/orders/' + tab.id + '/send', { version: tab.version });
    const groups = [1, 1].map(quantity => ({ items: [{ itemId: tab.items[0].id, quantity }] }));
    tab = await ok(a, '/orders/' + tab.id + '/bills', { version: tab.version, groups, extraCharges });
    const [first, sibling] = tab.bills;
    const path = '/bills/' + first.id;
    const endpoint = path + '/save-and-reprint';
    const jobs = async () => (await ok(a, '/printing/jobs?outletId=' + outlet.id)).filter(job =>
      job.reference_id === first.id && job.document_type === 'BILL_PREVIEW');
    const originals = await jobs();
    assert.equal(originals.length, 2);
    const change = { version: first.version, discountType: 'PERCENT', discountValue: 10, extraCharges: [], expectedTotal: 94.50 };
    denied(await request(b, endpoint, change));
    denied(await request(cashier, endpoint, change), [403]);
    denied(await request(a, endpoint, { ...change, extraCharges: [{ masterId: crypto.randomUUID() }] }), [422]);
    denied(await request(a, endpoint, { ...change, discountValue: 101 }), [422]);
    denied(await request(a, endpoint, { ...change, expectedTotal: 1 }), [409]);
    assert.equal((await ok(a, path)).version, first.version);
    assert.deepEqual(await jobs(), originals);
    const headers = { 'Idempotency-Key': crypto.randomUUID() };
    const [saved, replay] = await Promise.all([1,2].map(() => ok(a, endpoint, change, 'POST', headers)));
    assert.deepEqual(saved, replay);
    assert.equal(saved.version, first.version + 1);
    assert.equal(saved.status, 'OPEN');
    assert.equal(saved.bill_number, first.number);
    assert.equal(saved.order.status, 'BILL_PENDING');
    assert.equal(saved.order.table_id, seat.id);
    assert.deepEqual((await ok(a, '/orders/' + tab.id)).kots.map(kot => kot.id), tab.kots.map(kot => kot.id));
    assert.deepEqual(saved.payments, []);
    assert.equal(Number(saved.balance_due), 94.5);
    assert.equal(Number(saved.items[0].discount), 10);
    assert.equal(Number(saved.items[0].tax), 4.5);
    assert.deepEqual(saved.extra_charges, []);
    assert.equal((await ok(a, '/catalog?outletId=' + outlet.id)).tables.find(t => t.id === seat.id).active_order_id, tab.id);
    assert.equal(Number((await ok(a, '/bills/' + sibling.id)).total), 112.5);
    const after = await jobs();
    assert.equal(after.length, 4);
    assert.ok(after.filter(j => originals.some(o => o.id === j.id)).every(j => j.status === 'SUPPRESSED'));
    assert.equal(saved.bill_preview_print_job_ids.length, 2);
    const copies = after.filter(j => saved.bill_preview_print_job_ids.includes(j.id));
    assert.deepEqual(copies.map(j => j.printer_id).sort(), [receipt.id,secondReceipt.id].sort());
    for (const job of copies) {
      assert.equal(job.status, 'PENDING');
      assert.equal(job.payload.billVersion, saved.version);
      assert.equal(job.payload.billStatus, 'UNPAID');
      assert.deepEqual(job.payload.payments, []);
      assert.deepEqual(job.payload.extraCharges, []);
      assert.equal(Number(job.payload.taxBreakdown[0].cgst), 2.25);
      assert.equal(Number(job.payload.taxBreakdown[0].sgst), 2.25);
      assert.equal(Number(job.payload.total), 94.5);
      assert.equal(job.payload.paymentQrPayload, 'upi://pay?pa=qa@bank&am=94.50&cu=INR');
    }
    denied(await request(a, '/printing/jobs/' + originals[0].id + '/retry', { reason: 'Possible duplicate acknowledged' }), [409]);
    denied(await request(a, endpoint, change), [409]);
    denied(await request(a, endpoint, { ...change, version: saved.version }), [422]);
    denied(await request(a, path + '/settle', { version: first.version, payments: [{ method: 'CASH', amount: 112.50 }], cashTendered: 112.50 }), [409]);
    const copy = await ok(a, path + '/print-preview', { reason: 'Guest requested another copy' });
    assert.equal(Number(copy.payload.total), 94.5);
    assert.equal(copy.payload.paymentQrPayload, copies[0].payload.paymentQrPayload);
    const restored = await ok(a, endpoint, { version: saved.version, discountType: 'AMOUNT', discountValue: 0, extraCharges, expectedTotal: 112.5 });
    assert.equal(Number(restored.discount), 0);
    assert.equal(Number(restored.extra_charges[0].amount), 7.5);
    assert.equal((await jobs()).filter(j => j.status === 'PENDING').length, 2);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const audit = await ok(a, '/reports/bill-modifications?outletId=' + outlet.id + '&from=' + today + '&to=' + today + '&size=200');
    const changes = audit.rows.filter(row => row.entity_id === first.id && row.details.phase === 'SETTLEMENT_REPRINT');
    assert.equal(changes.length, 2);
    assert.ok(changes.some(row => row.details.before.service_charges[0]?.name === charge.name &&
      !row.details.after.service_charges.length && Number(row.details.after.discount) === 10));
    const settle = bill => ok(a, '/bills/' + bill.id + '/settle', { version: bill.version,
      payments: [{ method: 'CASH', amount: 112.5 }], cashTendered: 112.5 });
    const paid = await settle(restored);
    assert.equal(paid.status, 'PAID');
    assert.equal(paid.order.status, 'BILL_PENDING');
    assert.equal(Number(paid.receipt.total), 112.5);
    assert.equal(paid.receipt.paymentQrPayload, undefined);
    assert.equal((await jobs()).filter(j => j.status === 'PENDING').length, 0);
    denied(await request(a, endpoint, { ...change, version: paid.version }), [409]);
    assert.equal((await settle(sibling)).order.status, 'SETTLED');
  });
  await t.test('Open Bill reprint works with automatic preview off, discount permissions, zero totals and cancellation', async () => {
    const policy = '/settings/branches/' + outlet.branch_id + '/print-policy';
    const settings = { kotOnSend: true, ncKotOnSend: true, receiptAfterSettlement: true, billBeforePayment: false };
    await ok(a, policy, settings, 'PUT');
    try {
      const bill = await ok(a, '/open-bills', { outletId: outlet.id, items: [{ name: 'Manual item', quantity: 2, rate: 50 }] });
      const endpoint = '/bills/' + bill.id + '/save-and-reprint';
      const body = { version: bill.version, discountType: 'AMOUNT', discountValue: 10, extraCharges: [], expectedTotal: 90 };
      const editor = { name: 'Reprint editor', email: 'reprint-' + suffix + '@example.test', role: 'CASHIER',
        outletIds: [outlet.id], discountLimitType: 'AMOUNT', discountLimitValue: 10, permissions: ['BILL','BILL_MODIFY','PRINT_BILL'] };
      const staff = await ok(a, '/settings/users', { ...editor, password });
      denied(await request(await login(testStore.slug, editor.email, password), endpoint, body),[403]);
      await ok(a, '/settings/users/' + staff.id, { ...editor, active: true, permissions: [...editor.permissions,'DISCOUNT'] }, 'PUT');
      const allowed = await login(testStore.slug, editor.email, password);
      denied(await request(allowed, endpoint, { ...body, discountValue: 11, expectedTotal: 89 }), [422]);
      const changed = await ok(allowed, endpoint, body);
      assert.equal(changed.bill_number, bill.bill_number);
      assert.equal(changed.items[0].name, 'Manual item');
      assert.equal(Number(changed.total), 90);
      const previews = async () => (await ok(a, '/printing/jobs?outletId=' + outlet.id)).filter(job => job.reference_id === bill.id && job.status === 'PENDING');
      assert.equal((await previews()).length, 2);
      const zero = await ok(a, endpoint, { ...body, version: changed.version, discountValue: 100, expectedTotal: 0 });
      assert.equal(zero.status, 'OPEN');
      assert.equal(Number(zero.total), 0);
      assert.equal((await previews()).length, 2);
      assert.ok((await previews()).every(job => !job.payload.paymentQrPayload && !Number(job.payload.total)));
      await ok(a, '/bills/' + bill.id + '/cancel', { version: zero.version, reason: 'Local reprint test' });
      assert.equal((await previews()).length, 0);
      const cancelled = await ok(a, '/bills/' + bill.id);
      denied(await request(a, endpoint, { ...body, version: cancelled.version }), [409]);
    } finally {
      await ok(a, policy, { ...settings, billBeforePayment: true }, 'PUT');
    }
  });

  await t.test('branch-wide printer settings use Windows default when assignments are empty', async () => {
    const pcId = '5'.repeat(32);
    const catalogBranch = (await ok(a, '/catalog?outletId=' + secondOutlet.id)).outlet.branch_id;
    const fallback = { alias: 'win-' + 'f'.repeat(32), name: 'Windows default printer' };
    const explicit = { alias: 'win-' + 'e'.repeat(32), name: 'Dedicated bill printer' };
    const endpoint = '/settings/branches/' + catalogBranch + '/windows-printer-routes';
    const setup = { pcId, makeDefault: false, defaultPrinter: fallback, printers: [], kot: [], bills: [] };
    await ok(a, endpoint, setup, 'PUT');
    const catalog = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    const routing = { outletId: secondOutlet.id, items: [{ menuItemId: catalog.items[0].id, quantity: 1 }] };
    const headers = { 'X-Print-PC': pcId };
    const preview = await ok(a, '/printing/preview', routing, 'POST', headers);
    assert.equal(preview.groups[0].printer.device_key, fallback.alias);
    const otherCatalog = await ok(a, '/catalog?outletId=' + outlet.id);
    assert.ok(otherCatalog.printers.some(printer => printer.device_key === fallback.alias && printer.is_fallback));

    await ok(a, endpoint, { ...setup, printers: [explicit], bills: [explicit.alias] }, 'PUT');
    const explicitSettings = await ok(a, '/catalog?outletId=' + secondOutlet.id);
    const receipt = explicitSettings.printers.find(printer => printer.device_key === explicit.alias);
    assert.ok(receipt.is_receipt);
    await ok(a, '/settings/branches/' + catalogBranch + '/printer-assignments/' + receipt.id, {}, 'DELETE');

    const table = await ok(a, '/settings/tables', { outletId: secondOutlet.id, name: 'Windows default QA', section: 'Dining', seats: 2 });
    let order = await ok(a, '/orders', { outletId: secondOutlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 1, notes: '', customerName: '' });
    order = await ok(a, '/orders/' + order.id + '/items', { version: order.version, menuItemId: catalog.items[0].id, quantity: 1, variant: '', modifiers: [], notes: '' });
    order = await ok(a, '/orders/' + order.id + '/send', { version: order.version }, 'POST', headers);
    const kotId = order.kots[0].id;
    order = await ok(a, '/orders/' + order.id + '/bills', { version: order.version }, 'POST', headers);
    const bill = order.bills.find(row => row.status === 'OPEN');
    const total = Number(bill.total);
    await ok(a, '/bills/' + bill.id + '/settle', { version: bill.version, cashTendered: total,
      payments: [{ method: 'CASH', amount: total, reference: '' }] }, 'POST', headers);
    const jobs = await ok(a, '/printing/jobs?outletId=' + secondOutlet.id);
    assert.equal(jobs.find(job => job.reference_id === bill.id && job.document_type === 'BILL')?.device_key, fallback.alias);
    assert.equal(jobs.find(job => job.reference_id === kotId && job.document_type === 'KOT')?.device_key, fallback.alias);

    const email = 'branch-print-' + suffix + '@local.invalid';
    await ok(a, '/settings/users', { name: 'Branch print QA', email, password,
      role: 'KITCHEN', outletIds: [outlet.id, secondOutlet.id], permissions: ['PRINT_JOBS'] });
    const bridge = await login(testStore.slug, email, password);
    const keys = [fallback.alias, 'win-' + '9'.repeat(32)];
    assert.equal((await ok(bridge, '/printing/claim', { outletId: outlet.id, deviceKeys: keys })).jobs.length, 0);
    const claim = await ok(bridge, '/printing/claim', { outletId: secondOutlet.id, deviceKeys: keys });
    assert.equal(claim.jobs[0]?.reference_id, kotId);
  });
  await t.test('PC-local normal and NC KOT claims work across authorized outlets without pairing', async () => {
    const headers = { 'X-Local-Print-PC': '3'.repeat(32) };
    const endpoint = outletId => '/printing/local/claim?outletId=' + outletId;
    for (const location of [outlet, secondOutlet]) {
      const catalog = await ok(a, '/catalog?outletId=' + location.id);
      const item = catalog.items.find(row => row.available);
      const table = await ok(a, '/settings/tables', { outletId: location.id, name: 'PC-local QA', section: 'Dining', seats: 2 });
      let order = await ok(a, '/orders', { outletId: location.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 1, notes: '', customerName: '' });
      order = await ok(a, '/orders/' + order.id + '/items', { version: order.version, menuItemId: item.id, quantity: 1, variant: '', modifiers: [], notes: '' });
      const unsentId = order.items.find(line => !line.cancelled).id;
      order = await ok(a, '/orders/' + order.id + '/items/' + unsentId + '/cancel', { version: order.version });
      assert.ok(order.items.every(line => line.id !== unsentId || line.cancelled));
      assert.equal(order.status, 'CANCELLED');
      const emptyCatalog = await ok(a, '/catalog?outletId=' + location.id);
      assert.equal(emptyCatalog.tables.find(entry => entry.id === table.id).active_order_id, null);
      assert.equal((await ok(a, endpoint(location.id), {}, 'POST', headers)).jobs.length, 0);
      order = await ok(a, '/orders', { outletId: location.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 1, notes: '', customerName: '' });
      const itemEntry = '/orders/' + order.id + '/items/';
      order = await ok(a, '/orders/' + order.id + '/items', { version: order.version, menuItemId: item.id, quantity: 2, variant: '', modifiers: [], notes: '' });
      const sentId = order.items.find(line => !line.cancelled).id;
      const nc = location.id === secondOutlet.id;
      const department = nc ? await ok(a, '/settings/nc-departments', {
        outletId: location.id, name: 'PC-local QA department', active: true,
      }) : null;
      order = await ok(a, '/orders/' + order.id + '/send', {
        version: order.version, ...(department ? { ncDepartmentId: department.id, ncReason: 'QA staff meal' } : {}),
      }, 'POST', headers);
      denied(await request(b, endpoint(location.id), {}, 'POST', headers));
      assert.equal((await ok(a, endpoint(location.id), {}, 'POST', { 'X-Local-Print-PC': '4'.repeat(32) })).jobs.length, 0);
      const { jobs: [job] } = await ok(a, endpoint(location.id), {}, 'POST', headers);
      assert.equal(job.reference_id, order.kots[0].id);
      assert.equal(job.payload.lines[0].categoryId, item.category_id);
      assert.equal(job.payload.title, nc ? 'NC KOT' : 'KITCHEN ORDER');
      await ok(a, '/printing/jobs/' + job.id + '/ack', { status: 'PRINTED', claimToken: job.claim_token, error: '' });
      const removeSent = itemEntry + sentId + '/cancel';
      denied(await request(a, removeSent, { version: order.version }), [422]);
      denied(await request(a, removeSent, { version: order.version, reason: 'Guest removed item', quantity: 3 }), [422]);
      const remaining = await ok(a, removeSent, { version: order.version, reason: 'Guest removed one unit', quantity: 1 });
      assert.equal(remaining.status, 'OPEN');
      assert.equal(remaining.items.find(line => line.id === sentId).quantity, 1);
      assert.equal(remaining.items.find(line => line.id === sentId).sent_quantity, 1);
      assert.equal(remaining.kots[0].items[0].quantity, 2);
      const { jobs: [partial] } = await ok(a, endpoint(location.id), {}, 'POST', headers);
      assert.equal(partial.document_type, 'KOT_CANCEL');
      assert.equal(partial.printer_id, job.printer_id);
      assert.equal(partial.payload.lines[0].quantity, 1);
      await ok(a, '/printing/jobs/' + partial.id + '/ack', { status: 'PRINTED', claimToken: partial.claim_token, error: '' });
      const emptied = await ok(a, removeSent, { version: remaining.version, reason: 'Guest removed item', quantity: 1 });
      assert.equal(emptied.status, 'CANCELLED');
      const released = await ok(a, '/catalog?outletId=' + location.id);
      assert.equal(released.tables.find(entry => entry.id === table.id).active_order_id, null);
      const { jobs: [voidJob] } = await ok(a, endpoint(location.id), {}, 'POST', headers);
      assert.equal(voidJob.document_type, 'KOT_CANCEL');
      assert.equal(voidJob.printer_id, job.printer_id);
      assert.equal(voidJob.payload.reason, 'Guest removed item');
      assert.equal(voidJob.payload.lines.length, 1);
      assert.equal(voidJob.payload.lines[0].category_id, item.category_id);
    }
  });
  await t.test('voiding matching KOT entries queues one slip for the chosen quantity', async () => {
    const headers = { 'X-Local-Print-PC': '7'.repeat(32) };
    const endpoint = '/printing/local/claim?outletId=' + outlet.id;
    const table = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Grouped void QA', section: 'Dining', seats: 2 });
    let groupOrder = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 1, notes: '', customerName: '' });
    for (let count = 0; count < 3; count++) {
      groupOrder = await ok(a, '/orders/' + groupOrder.id + '/items', { version: groupOrder.version,
        menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [], notes: '' });
    }
    groupOrder = await ok(a, '/orders/' + groupOrder.id + '/send', { version: groupOrder.version }, 'POST', headers);
    const {jobs:[original]} = await ok(a, endpoint, {}, 'POST', headers);
    await ok(a, '/printing/jobs/' + original.id + '/ack', {status:'PRINTED',claimToken:original.claim_token,error:''});
    const path = '/kots/' + groupOrder.kots[0].id + '/void-items';
    const body = {version:groupOrder.version,orderItemIds:groupOrder.items.map(item => item.id),quantity:2,reason:'Guest removed two portions'};
    denied(await request(cashier, path, body),[403]);
    denied(await request(a, path, {...body,quantity:4}),[422]);
    const remaining = await ok(a, path, body);
    assert.equal(remaining.status,'OPEN');
    assert.equal(remaining.items.filter(item => !item.cancelled).length,1);
    const {jobs:[slip]} = await ok(a, endpoint, {}, 'POST', headers);
    assert.equal(slip.document_type,'KOT_CANCEL');
    assert.equal(slip.original_job_id,original.id);
    assert.equal(slip.payload.lines.reduce((sum,line) => sum + line.quantity,0),2);
    assert.equal((await ok(a, endpoint, {}, 'POST', headers)).jobs.length,0);
  });
  await t.test('mobile printing uses the paired PC with atomic claims, cutover and separate expiry', async () => {
    const branch = await ok(a,'/settings/branches',{name:'Background print QA',address:''});
    const loc = await ok(a,'/settings/outlets',{branchId:branch.id,name:'Background Dining',
      serviceModes:['DINE_IN'],paymentMethods:['CASH'],currency:'INR',timezone:'Asia/Kolkata'});
    const category = await ok(a,'/settings/categories',{outletId:loc.id,name:'Mobile mains',department:'Kitchen',sortOrder:1});
    const item = await ok(a,'/settings/items',{outletId:loc.id,categoryId:category.id,name:'Mobile meal',
      description:'',price:100,taxRate:0,available:true,variants:[],modifiers:[]});
    const pairing = '/print-device/branches/'+branch.id+'/pairing';
    denied(await request(cashier,pairing,{}),[403]);
    const {code} = await ok(a,pairing,{});
    denied(await request(null,'/print-device/pair',{code}),[401]);
    const {token,pcId} = await ok(null,'/print-device/pair',{code},'POST',{Authorization:'Bearer '+code});
    denied(await request(null,'/print-device/pair',{code},'POST',{Authorization:'Bearer '+code}),[401]);
    const device = {Authorization:'Bearer '+token};
    const deviceCall = (path,body={}) => ok(null,'/print-device/'+path,body,'POST',device);
    const smokeAndroid = {'User-Agent':'Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile'};
    const smokeIOS = {'User-Agent':'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile'};
    const statusPath = '/print-device/outlets/'+loc.id+'/status';
    const catalogPath = '/catalog?outletId='+loc.id;
    const db = new pg.Client({host:databaseUrl.hostname,port:Number(databaseUrl.port || 5432),database:databaseUrl.pathname.slice(1),
      user:env.DB_USERNAME,password:env.DB_PASSWORD});
    async function database(sql,params=[]) {
      await db.query('begin');
      try {
        await db.query("select set_config('app.tenant_id',$1,true)",[a.data.tenant.id]);
        const result = await db.query(sql,params);
        await db.query('commit');
        return result;
      } catch(error) { await db.query('rollback'); throw error; }
    }
    await db.connect();
    try {
      const create = async (name,headers) => {
        const table = await ok(a,'/settings/tables',{outletId:loc.id,name,section:'Dining',seats:2});
        let current = await ok(a,'/orders',{outletId:loc.id,tableId:table.id,serviceMode:'DINE_IN',covers:1,notes:'',customerName:''},'POST',headers);
        current = await ok(a,'/orders/'+current.id+'/items',{version:current.version,menuItemId:item.id,quantity:1,variant:'',modifiers:[],notes:''},'POST',headers);
        return ok(a,'/orders/'+current.id+'/send',{version:current.version},'POST',headers);
      };
      const first = await create('Phone KOT',smokeAndroid);
      let status = await ok(a,statusPath+'?orderId='+first.id);
      assert.ok(status.paired);
      assert.equal(status.jobs[0].status,'QUEUED');
      denied(await request(b,statusPath),[403,404]);
      assert.equal((await ok(a,'/printing/local/claim?outletId='+loc.id,{},'POST',{'X-Local-Print-PC':'1'.repeat(32)})).jobs.length,0);
      const two = await Promise.all([deviceCall('claim'),deviceCall('claim')]);
      const [kot] = two.flatMap(claim => claim.jobs);
      assert.equal(two.flatMap(claim => claim.jobs).length,1);
      assert.equal(kot.target_pc_id,pcId);
      assert.equal((Date.parse(kot.expires_at)-Date.parse(kot.created_at))/60000,20);
      const plan = [{id:'test-delivery',printer:'QA Thermal',copy:1,lines:[0],categories:[category.id]}];
      const control = {jobId:kot.id,claimToken:kot.claim_token};
      denied(await request(null,'/print-device/start',{...control,claimToken:crypto.randomUUID(),plan},'POST',device),[409]);
      await deviceCall('start',{...control,plan});
      await deviceCall('result',{...control,status:'PRINTED',deliveries:{'test-delivery':'PRINTED'}});
      assert.equal((await ok(a,statusPath+'?orderId='+first.id)).jobs[0].status,'SENT_TO_PRINTER');

      const group = await ok(a,'/orders/'+first.id+'/bills',{version:first.version},'POST',smokeIOS);
      const bill = group.bills.find(row => row.status==='OPEN');
      const previewClaim = await deviceCall('claim');
      const [previewJob] = previewClaim.jobs;
      assert.equal(previewJob.document_type,'BILL_PREVIEW');
      assert.equal(previewJob.payload.title,'BILL PREVIEW');
      assert.equal(previewJob.payload.payments.length,0);
      assert.equal((Date.parse(previewJob.expires_at)-Date.parse(previewJob.created_at))/3600000,24);
      const updated = await ok(a,'/bills/'+bill.id+'/save-and-reprint',{
        version:bill.version,discountType:'AMOUNT',discountValue:5,extraCharges:[],expectedTotal:95
      },'POST',smokeIOS);
      denied(await request(null,'/print-device/start',{jobId:previewJob.id,claimToken:previewJob.claim_token,plan},'POST',device),[409]);
      const {jobs:[revised]} = await deviceCall('claim');
      assert.equal(revised.id,updated.bill_preview_print_job_ids[0]);
      assert.equal(revised.target_pc_id,pcId);
      assert.equal(revised.document_type,'BILL_PREVIEW');
      assert.equal(Number(revised.payload.total),95);
      assert.equal(revised.payload.paymentQrPayload,'upi://pay?pa=qa@bank&am=95.00&cu=INR');
      await deviceCall('start',{jobId:revised.id,claimToken:revised.claim_token,plan});
      await deviceCall('result',{jobId:revised.id,claimToken:revised.claim_token,status:'PRINTED',deliveries:{'test-delivery':'PRINTED'}});
      await ok(a,'/bills/'+bill.id+'/settle',{version:updated.version,cashTendered:95,payments:[{method:'CASH',amount:95,reference:''}]},'POST',smokeIOS);
      const {jobs:[billJob]} = await deviceCall('claim');
      assert.equal(billJob.document_type,'BILL');
      assert.equal(billJob.payload.title,'RECEIPT');
      assert.equal(billJob.payload.payments[0].method,'CASH');
      assert.equal((Date.parse(billJob.expires_at)-Date.parse(billJob.created_at))/3600000,24);
      await deviceCall('start',{jobId:billJob.id,claimToken:billJob.claim_token,plan});
      await deviceCall('result',{jobId:billJob.id,claimToken:billJob.claim_token,status:'PRINTED',deliveries:{'test-delivery':'PRINTED'}});

      const uncertainOrder = await create('Crash after print start',smokeAndroid);
      const uncertainClaim = await deviceCall('claim');
      const [uncertainJob] = uncertainClaim.jobs;
      assert.equal(uncertainJob.document_type,'KOT');
      await deviceCall('start',{jobId:uncertainJob.id,claimToken:uncertainJob.claim_token,plan});
      const stale = await create('Expired KOT',smokeAndroid);
      const staleStatus = await ok(a,statusPath+'?orderId='+stale.id);
      assert.equal(staleStatus.jobs[0].status,'QUEUED');
      await database("update print_pcs set last_seen_at=now()-interval '1 minute' where id=$1",[pcId]);
      assert.equal((await ok(a,statusPath)).online,false);
      await database("update print_jobs set expires_at=now()-interval '1 second' where id=$1",[staleStatus.jobs[0].id]);
      await database("update print_jobs set claimed_at=now()-interval '121 seconds' where id=$1",[uncertainJob.id]);
      const deadline = Date.now()+24000;
      do {
        status = await ok(a,statusPath);
        if (status.jobs.find(row => row.id===uncertainJob.id)?.status==='NEEDS_REVIEW' &&
            status.jobs.find(row => row.id===staleStatus.jobs[0].id)?.status==='FAILED') break;
        await new Promise(resolve => setTimeout(resolve,1000));
      } while (Date.now()<deadline);
      assert.equal(status.jobs.find(row => row.id===uncertainJob.id).status,'NEEDS_REVIEW');
      assert.equal(status.jobs.find(row => row.id===staleStatus.jobs[0].id).status,'FAILED');
      assert.equal((await deviceCall('claim')).jobs.length,0);
      assert.equal((await ok(a,statusPath)).online,true);
      assert.ok((await ok(a,catalogPath)).outlet);
    } finally { await db.end(); }
  });
  await t.test('shared categories retain the selected group through QR, KOT, billing and reports', async () => {
    const categoryInput = { outletId: outlet.id, groupId: categoryA.group_id, name: categoryA.name,
      department: categoryA.department, sortOrder: categoryA.sort_order, available: true };
    try {
      await ok(a, `/settings/categories/${categoryA.id}`, { ...categoryInput, groupIds: [categoryA.group_id, categoryB.group_id] }, 'PUT');
      const catalog = await ok(a, '/catalog?outletId=' + outlet.id);
      assert.deepEqual([...catalog.categories.find(row => row.id === categoryA.id).group_ids].sort(), [categoryA.group_id, categoryB.group_id].sort());
      const sharedTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Shared groups ' + suffix, section: 'Dining', seats: 4 });
      let order = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: sharedTable.id, covers: 2 });
      denied(await request(a, `/orders/${order.id}/items`, { version: order.version, menuItemId: itemA.id, categoryId: categoryA.id, groupId: categoryA.id, quantity: 1 }), [422]);
      for (const groupId of [categoryA.group_id, categoryB.group_id]) {
        order = await ok(a, `/orders/${order.id}/items`, { version: order.version, menuItemId: itemA.id, categoryId: categoryA.id, groupId, quantity: 1 });
      }
      assert.deepEqual(order.items.map(line => line.menu_group_id).sort(), [categoryA.group_id, categoryB.group_id].sort());
      order = await ok(a, `/orders/${order.id}/send`, { version: order.version });
      order = await ok(a, `/orders/${order.id}/bills`, { version: order.version, groups: order.items.map(line => ({ items: [{ itemId: line.id, quantity: 1 }] })) });
      for (const row of order.bills) {
        let bill = await ok(a, `/bills/${row.id}`);
        assert.ok([categoryA.group_id, categoryB.group_id].includes(bill.items[0].menu_group_id));
        if (bill.items[0].menu_group_id === categoryA.group_id) {
          const original = bill.items[0];
          const lines = [
            { billItemId: original.bill_item_id, menuItemId: itemA.id, quantity: 1, variant: '', modifiers: [] },
            { menuItemId: itemA.id, categoryId: categoryA.id, groupId: categoryB.group_id, quantity: 1, variant: '', modifiers: [] },
          ];
          denied(await request(a, `/bills/${bill.id}/items`, { version: bill.version, reason: 'Verify invalid group', items: [lines[0], { ...lines[1], groupId: categoryA.id }] }, 'PUT'), [422]);
          bill = await ok(a, `/bills/${bill.id}/items`, { version: bill.version, reason: 'Add shared group item', items: lines }, 'PUT');
          assert.deepEqual(bill.items.map(line => line.menu_group_id).sort(), [categoryA.group_id, categoryB.group_id].sort());
        }
        await ok(a, `/bills/${bill.id}/settle`, { version: bill.version, payments: [{ method: 'CASH', amount: Number(bill.total) }], cashTendered: Number(bill.total) });
      }
      const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
      const report = await ok(a, `/reports/group-sales?outletId=${outlet.id}&from=${today}&to=${today}&size=200`);
      assert.ok(report.rows.some(row => row.group_id === categoryA.group_id));
      assert.ok(report.rows.some(row => row.group_id === categoryB.group_id));
      const qrTable = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Shared group QR ' + suffix, section: 'Dining', seats: 4 });
      const code = await ok(a, '/qr/codes', { outletId: outlet.id, tableId: qrTable.id });
      const token = new URL(code.url).pathname.split('/').at(-1);
      const menu = await ok(null, `/qr/public/${token}`);
      assert.deepEqual(menu.items.filter(row => row.id === itemA.id).map(row => row.group_id).sort(), [categoryA.group_id, categoryB.group_id].sort());
      const login = await request(null, `/qr/public/${token}/session`, { name: 'Group guest', mobile: '9876501234' });
      const cookie = login.headers.getSetCookie().find(value => value.startsWith('pos_qr_guest='))?.split(';')[0];
      assert.ok(cookie);
      const submitted = await request(null, '/qr/public/requests', { type: 'ORDER', items: [{ menuItemId: itemA.id, categoryId: categoryA.id, groupId: categoryB.group_id, quantity: 1 }] }, 'POST', { Cookie: cookie });
      assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
      const steward = await ok(a, '/settings/stewards', { branchId: catalog.outlet.branch_id, name: 'Group waiter ' + suffix, active: true });
      const accepted = await ok(a, `/qr/requests/${submitted.data.id}`, { action: 'ACCEPT', stewardId: steward.id });
      const qrOrder = await ok(a, `/orders/${accepted.orderId}`);
      assert.equal(qrOrder.items[0].menu_group_id, categoryB.group_id);
      await ok(a, `/orders/${qrOrder.id}/cancel`, { version: qrOrder.version, reason: 'Shared group test complete' });
    } finally {
      await ok(a, `/settings/categories/${categoryA.id}`, { ...categoryInput, groupIds: [categoryA.group_id] }, 'PUT');
    }
  });
  await t.test('Cover pass isolation, disabled guard, retry, rollback, partial/full use, correction and reversal', async () => {
    const path='/cover-passes';
    const sale={outletId:outlet.id, customerName:'Local cover', mobile:'9999999999',amount:150,paymentMethod:'CASH'};
    const admin=await ok(null,'/platform/login',{email:env.APP_PLATFORM_ADMIN_EMAIL,password:env.APP_PLATFORM_ADMIN_PASSWORD});
    const authorization={Authorization:'Bearer '+admin.token};
    const tenant=a.data.tenant;
    const platformPath='/platform/tenants/'+tenant.id;
    const toggle=async enabled=>{
      const result=await ok(null,platformPath,{plan:'Standard',status:'ACTIVE',reason:'Cover access QA',coverChargesEnabled:enabled},'PUT',authorization);
      assert.equal(result.cover_charges_enabled,enabled);
      assert.equal((await ok(a,'/auth/me')).tenant.cover_charges_enabled,enabled);
      denied(await request(a,'/settings/business',{name:tenant.name,receiptAddress:'',taxNumber:'',phone:'',receiptFooter:'',coverChargesEnabled:!enabled},'PATCH'),[403]);
      assert.equal((await ok(a,'/auth/me')).tenant.cover_charges_enabled,enabled);
      assert.equal((await ok(b,'/auth/me')).tenant.cover_charges_enabled,b.data.tenant.cover_charges_enabled);
    };
    assert.equal(a.data.tenant.cover_charges_enabled,false);
    const coverReport='/reports/cover-charges?outletId='+outlet.id+'&from=2022-01-01&to=2031-12-31';
    denied(await request(a,coverReport),[403]);
    denied(await request(a,platformPath,{plan:'Standard',status:'ACTIVE',reason:'Owner cannot grant',coverChargesEnabled:true},'PUT'),[401]);
    denied(await request(a,path,sale),[403]);
    denied(await request(a,path+'?outletId='+outlet.id),[403]);
    await toggle(true);
    try {
      for(const invalid of [{amount:0},{amount:1.001},{paymentMethod:'invalid'},{expiresAt:'2020-01-01T00:00:00Z'}])
        denied(await request(a,path,{...sale,...invalid}),[400,422]);
      const headers={'Idempotency-Key':crypto.randomUUID()};
      const pass=await ok(a,path,sale,'POST',headers);
      assert.equal((await ok(a,path,sale,'POST',headers)).id,pass.id);
      const lookup={outletId:outlet.id,code:pass.pass_code};
      const verify=()=>ok(a,path+'/verify',lookup);
      denied(await request(b,path+'/verify',lookup));
      denied(await request(a,path+'/verify',{...lookup,outletId:secondOutlet.id}),[404]);
      const make=()=>ok(a,'/open-bills',{outletId:outlet.id,items:[{name:'Cover dinner',quantity:1,rate:100}]});
      const bill=await make();
      const url='/bills/'+bill.id;
      const body={version:bill.version,payments:[{method:'CASH',amount:50}],coverPassCode:pass.pass_code,coverPassAmount:50};
      await toggle(false);
      denied(await request(a,url+'/settle',body),[403]);
      denied(await request(a,path+'/verify',lookup),[403]);
      denied(await request(a,path,sale,'POST',headers),[403]);
      denied(await request(a,coverReport),[403]);
      denied(await request(a,coverReport.replace('cover-charges?', 'cover-charges/export?')),[403]);
      await toggle(true);
      for (const patch of [{payments:[]},{coverPassAmount:0},{coverPassAmount:101},{coverPassAmount:null},{payments:[{method:'Cover pass',amount:50}]}])
        denied(await request(a,url+'/settle',{...body,...patch}),[422]);
      assert.equal(Number((await verify()).remaining_amount),150);
      const first=await ok(a,url+'/settle',body);
      assert.equal(Number(first.balance_due),0);
      assert.equal(first.payments.length,2);
      const corrected=await ok(a,url+'/correct-payment',{payment:{version:first.version,payments:[{method:'CASH',amount:50}]},reason:'Cover correction'});
      assert.equal(corrected.payments.length,2);
      const next=await make();
      const paid=await ok(a,'/bills/'+next.id+'/settle',{...body,version:next.version,payments:[],coverPassAmount:100});
      assert.equal(Number(paid.balance_due),0);
      assert.equal(paid.receipt.payments[0].method,'Cover pass');
      denied(await request(a,path+'/verify',lookup),[404]);
      await ok(a,url+'/reverse',{version:corrected.version,reopen:false,reason:'Reverse cover test',refundReference:'TEST'});
      assert.equal(Number((await verify()).remaining_amount),50);
      const ledger=await ok(a,coverReport+'&search=Local%20cover');
      assert.equal(ledger.totalElements,1);
      assert.equal(Number(ledger.totals.collected),150);
      assert.equal(Number(ledger.totals.redeemed),100);
      assert.equal(Number(ledger.totals.balance),50);
      assert.equal(ledger.rows[0].mobile,sale.mobile);
      assert.ok(ledger.rows[0].issued_by);
      assert.equal(ledger.rows[0].bill_history.length,2);
      assert.equal(ledger.rows[0].bill_history.filter(r=>r.reversed_at).length,1);
      assert.ok(!JSON.stringify(ledger).includes(pass.pass_code));
      assert.equal((await ok(a,coverReport.replace(outlet.id,secondOutlet.id))).totalElements,0);
      const race=await Promise.all([make(),make()]);
      const results=await Promise.all(race.map(row=>request(a,'/bills/'+row.id+'/settle',{...body,version:row.version})));
      assert.equal(results.filter(r=>r.status===200).length,1);
      const loser=results.findIndex(r=>r.status!==200);
      denied(results[loser],[404,409,422]);
      await ok(a,'/bills/'+race[loser].id+'/cancel',{version:race[loser].version,reason:'Race cleanup'});
      denied(await request(a,path+'/verify',lookup),[404]);
      const pair=await Promise.all([40,80].map(amount=>ok(a,path,{...sale,amount})));
      const multiBill=await make();
      const multiUrl='/bills/'+multiBill.id;
      const parts=pair.map((p,i)=>({code:p.pass_code,amount:i?35:40}));
      const multi={version:multiBill.version,payments:[{method:'CASH',amount:25}],coverPasses:parts};
      const balances=async()=>Promise.all(pair.map(async p=>Number((await ok(a,path+'?outletId='+outlet.id)).find(x=>x.id===p.id).remaining_amount)));
      await toggle(false);
      denied(await request(a,multiUrl+'/settle',multi),[403]);
      denied(await request(a,path+'/'+pair[0].id+'/resend',{outletId:outlet.id}),[403]);
      await toggle(true);
      denied(await request(a,path+'/'+pair[0].id+'/resend',{outletId:outlet.id}),[409]);
      for(const patch of [
        {coverPasses:[parts[0],{code:parts[0].code.toLowerCase(),amount:35}]},
        {coverPasses:[parts[0],{code:parts[1].code,amount:70}]},
        {coverPasses:[parts[0],{code:parts[1].code,amount:0}]},
        {coverPassCode:parts[0].code,coverPassAmount:40},
        {payments:[]}
      ])denied(await request(a,multiUrl+'/settle',{...multi,...patch}),[400,422]);
      assert.deepEqual(await balances(),[40,80]);
      const replayKey={'Idempotency-Key':crypto.randomUUID()};
      const settled=await ok(a,multiUrl+'/settle',multi,'POST',replayKey);
      assert.deepEqual(await ok(a,multiUrl+'/settle',multi,'POST',replayKey),settled);
      assert.equal(Number(settled.receipt.payments.find(p=>p.method==='Cover pass').amount),75);
      assert.deepEqual(await balances(),[0,45]);
      const adjusted=await ok(a,multiUrl+'/correct-payment',{payment:{version:settled.version,payments:[{method:'UPI',amount:25}]},reason:'Test multi pass correction'});
      assert.deepEqual(await balances(),[0,45]);
      await toggle(false);
      await ok(a,multiUrl+'/reverse',{version:adjusted.version,reopen:false,reason:'Restore both passes',refundReference:'QA'});
      await toggle(true);
      assert.deepEqual(await balances(),[40,80]);
      const parallel=await Promise.all([make(),make()]);
      const attempts=await Promise.all(parallel.map((b,i)=>request(a,'/bills/'+b.id+'/settle',
        {...multi,version:b.version,coverPasses:i?[...parts].reverse():parts})));
      assert.equal(attempts.filter(r=>r.status===200).length,1);
      const other=attempts.findIndex(r=>r.status!==200);
      denied(attempts[other],[404,409,422]);
      assert.deepEqual(await balances(),[0,45]);
      await ok(a,'/bills/'+parallel[other].id+'/cancel',{version:parallel[other].version,reason:'Multi race cleanup'});
    } finally {
      await toggle(false);
      await ok(null,'/platform/logout',{},'POST',authorization);
    }
  });

  await t.test('Open Bill bypasses KOT, respects permissions, edits, settles, reports and cancels', async () => {
    const endpoint = '/open-bills';
    const body = { outletId: outlet.id, customerName: 'Manual sale', customerPhone: '9999999999',
      items: [{ name: 'Event package', quantity: 2, rate: 125 }, { name: 'Extras', quantity: 1, rate: 50 }] };
    denied(await request(cashier, endpoint, body), [403]);
    await ok(a, endpoint + '/taxes?outletId=' + outlet.id);
    denied(await request(a, endpoint, { ...body, items: [{ ...body.items[0], taxId: crypto.randomUUID() }] }), [422]);
    const headers = { 'Idempotency-Key': crypto.randomUUID() };
    const bill = await ok(a, endpoint, body, 'POST', headers);
    assert.equal((await ok(a, endpoint, body, 'POST', headers)).id, bill.id);
    assert.equal(bill.order.service_mode, 'OPEN_BILL');
    assert.equal(Number(bill.total), 300);
    assert.equal(bill.items[0].name, 'Event package');
    const orderDetail = await ok(a, '/orders/' + bill.order_id);
    assert.equal(orderDetail.items.length, 0);
    assert.equal(orderDetail.kots?.length || 0, 0);
    const edited = await ok(a, '/bills/' + bill.id + '/items', { version: bill.version, reason: 'Remove extras', manualItems: body.items.slice(0,1) }, 'PUT');
    assert.equal(Number(edited.total), 250);
    await ok(a, '/bills/' + bill.id + '/settle', { version: edited.version, cashTendered: 250, payments: [{method:'CASH', amount:250}] });
    const date = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const report = await ok(a, '/reports/open-bills?outletId=' + outlet.id + '&from=' + date + '&to=' + date + '&search=' + encodeURIComponent(bill.bill_number));
    assert.ok(report.rows.some(r => r.id === bill.id && r.cashier && r.status === 'PAID'));
    const tax = await ok(a, '/settings/menu-masters/taxes', {outletId: outlet.id, name:'Open sale tax',rate:5});
    const charge = await ok(a, '/settings/bill-charges', {outletId: outlet.id,name:'Open sale service', rate:10,active:true});
    const other = await ok(a, endpoint, {...body, items:[{name:'Venue',quantity:1,rate:200,taxId:tax.id}],
      discountType:'PERCENT',discountValue:10,extraCharges:[{masterId:charge.id}]});
    assert.equal(Number(other.tax),9);
    assert.equal(Number(other.extra_charges[0].amount),18);
    assert.equal(Number(other.total),207);
    await ok(a, '/bills/' + other.id + '/cancel', {version:other.version, reason:'Duplicate'});
    assert.equal((await ok(a, '/orders/' + other.order_id)).status, 'CANCELLED');
    assert.equal(Number((await ok(a, '/bills/' + other.id)).balance_due), 0);
    for (const type of ['open-bills','bill-reprints']) {
      const result = await ok(a, '/reports/' + type + '?outletId=' + outlet.id + '&from=' + date + '&to=' + date + '&search=' + encodeURIComponent(other.bill_number));
      const row = result.rows.find(r => r.id === other.id);
      assert.equal(Number(row.total), 207);
      assert.equal(Number(row.balance_due), 0);
      assert.equal(Number(result.totals.total), 0);
    }
  });
  await t.test('open category items retain group, price and notes through KOT and billing', async () => {
    const tax = await ok(a, '/settings/menu-masters/taxes', { outletId: outlet.id, name: 'Open category GST ' + suffix, rate: 5 });
    const table = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Open category ' + suffix, section: 'QA', seats: 2 });
    let order = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 2 });
    order = await ok(a, '/orders/' + order.id + '/open-category-items', {
      version: order.version, groupId: categoryA.group_id, categoryId: categoryA.id,
      name: 'Custom platter', rate: 125, quantity: 2, notes: 'Less spicy', taxId: tax.id
    });
    const line = order.items.find(item => item.name === 'Custom platter');
    assert.ok(line);
    assert.equal(line.menu_item_id, null);
    assert.equal(Number(line.unit_price), 125);
    order = await ok(a, '/orders/' + order.id + '/send', { version: order.version });
    order = await ok(a, '/orders/' + order.id + '/bills', { version: order.version,
      groups: [{ items: [{ itemId: line.id, quantity: 1 }] }, { items: [{ itemId: line.id, quantity: 1 }] }] });
    for (const entry of order.bills.filter(b => b.status === 'OPEN')) {
      const bill = await ok(a, '/bills/' + entry.id);
      assert.ok(bill.items.some(item => (item.snapshot || item).name === 'Custom platter'));
      assert.equal(Number(bill.tax), 6.25);
      assert.equal(Number(bill.total), 131.25);
      await ok(a, '/bills/' + bill.id + '/settle', { version: bill.version, cashTendered: 131.25, payments: [{ method: 'CASH', amount: 131.25 }] });
    }
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const report = await ok(a, '/reports/item-sales?outletId=' + outlet.id + '&from=' + today + '&to=' + today + '&size=200');
    assert.ok(report.rows.some(row => row.name === 'Custom platter'));
    const item = report.rows.find(row => row.name === 'Custom platter');
    assert.equal(Number(item.quantity), 2);
    assert.equal(Number(item.tax), 12.50);
    for (const type of ['item-sales', 'tax-settlement', 'group-sales', 'daily-sales']) {
      const exported = await request(a, '/reports/' + type + '/export?outletId=' + outlet.id + '&from=' + today + '&to=' + today);
      assert.equal(exported.status, 200, type);
      assert.ok(typeof exported.data === 'string' && exported.data.length > 0, type);
      if (type === 'item-sales') assert.match(exported.data, /Custom platter/);
    }
  });
  await t.test('open category NC ticket requires a department and reason', async () => {
    const table = await ok(a, '/settings/tables', { outletId: outlet.id, name: 'Open NC ' + suffix, section: 'QA', seats: 2 });
    const department = await ok(a, '/settings/nc-departments', { outletId: outlet.id, name: 'Open NC ' + suffix, active: true });
    let order = await ok(a, '/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 1 });
    order = await ok(a, '/orders/' + order.id + '/open-category-items', { version: order.version,
      groupId: categoryA.group_id, categoryId: categoryA.id, name: 'NC custom', rate: 100, quantity: 1, notes: 'Staff meal' });
    const send = '/orders/' + order.id + '/send';
    denied(await request(a, send, { version: order.version, ncDepartmentId: department.id }), [422]);
    order = await ok(a, send, { version: order.version, ncDepartmentId: department.id, ncReason: 'Staff meal' });
    assert.equal(Number(order.total), 0);
    const dest=await ok(a,'/settings/tables',{outletId:outlet.id,name:'NC destination',seats:2});
    order=await ok(a,'/orders/'+order.id+'/transfer-items',{version:order.version,tableId:dest.id,reason:'NC moved',items:[{itemId:order.items[0].id,quantity:1}]});
    assert.equal(Number(order.total),0);
    assert.equal(order.items[0].non_chargeable,true);
    assert.equal(order.kots[0].nc_department_name,department.name);
    await ok(a, '/orders/' + order.id + '/cancel', { version: order.version, reason: 'QA cleanup' });
  });
  await t.test('logout revokes server session', async () => {
    await ok(cashier, '/auth/logout', {});
    assert.equal((await request(cashier, '/auth/me')).status, 401);
  });
});

test('Platform administrator controls access and audits subscriptions without tenant privileges', {
  skip: !env.APP_PLATFORM_ADMIN_EMAIL || !env.APP_PLATFORM_ADMIN_PASSWORD,
}, async () => {
  const platformLogin = { email: env.APP_PLATFORM_ADMIN_EMAIL, password: env.APP_PLATFORM_ADMIN_PASSWORD };
  assert.equal((await request(null, '/platform/tenants')).status, 401);
  assert.equal((await request(null, '/platform/login', { ...platformLogin, password: 'wrong-password' })).status, 401);
  assert.equal((await request(null, '/platform/login', platformLogin, 'POST', { Origin: 'https://untrusted.invalid' })).status, 403);
  const admin = await ok(null, '/platform/login', platformLogin);
  const authorization = { Authorization: 'Bearer ' + admin.token };
  const other = await login('coastal', 'owner@coastal.test');
  assert.equal((await request(other, '/platform/tenants')).status, 401);
  assert.equal((await request(null, '/auth/me', undefined, 'GET', authorization)).status, 401);
  const tenant = { businessName: 'Platform test ' + suffix, slug: 'platform-' + suffix,
    name: 'Test owner', email: 'owner-' + suffix + '@example.test', password, maxBranches: 1, maxUsers: 1,
    startsOn: '2020-01-01', endsOn: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10) };
  const invalid = await request(null, '/platform/tenants', { ...tenant, slug: '-bad', name: ' ', password: 'short' }, 'POST', authorization);
  assert.equal(invalid.status, 400);
  assert.ok(invalid.data.fieldErrors.slug);
  assert.ok(invalid.data.fieldErrors.name);
  assert.ok(invalid.data.fieldErrors.password);
  assert.ok(!JSON.stringify(invalid.data).includes('short'));
  const badDates = await request(null, '/platform/tenants', { ...tenant, endsOn: '2019-12-31' }, 'POST', authorization);
  assert.equal(badDates.status, 422);
  assert.ok(badDates.data.fieldErrors.endsOn);
  await ok(null, '/platform/tenants', tenant, 'POST', authorization);
  const duplicate = await request(null, '/platform/tenants', tenant, 'POST', authorization);
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.fieldErrors.slug, 'Choose a different Property ID.');
  const customer = await login(tenant.slug, tenant.email, password);
  const id = customer.data.tenant.id;
  const all = await ok(null, '/platform/tenants', undefined, 'GET', authorization);
  const createdStore = all.find(row => row.id === id);
  assert.equal(createdStore.cover_charges_enabled,false);
  assert.equal(createdStore.max_branches, 1);
  assert.equal(createdStore.max_users, 1);
  assert.equal(createdStore.is_demo, false);
  assert.equal(createdStore.starts_on, tenant.startsOn);
  assert.equal(createdStore.expires_at, new Date(Date.parse(tenant.endsOn + 'T00:00:00+05:30') + 86400000).toISOString().replace('.000Z', 'Z'));
  assert.ok(all.some(row => row.slug === 'saffron' && row.is_demo));
  assert.equal((await request(customer, '/settings/branches', { name: 'Over quota', address: '' })).status, 422);
  const extraUser = { name: 'Quota check user', email: 'quota-' + suffix + '@example.test', password,
    role: 'CASHIER', outletIds: [customer.data.outlets[0].id] };
  assert.equal((await request(customer, '/settings/users', extraUser)).status, 422);
  assert.ok(all.some(row => row.id === other.data.tenant.id));
  const path = '/platform/tenants/' + id;
  const paymentQrPath = path + '/payment-qr';
  assert.equal((await request(null, paymentQrPath)).status, 401);
  const initialQr = await ok(null, paymentQrPath, undefined, 'GET', authorization);
  assert.equal(initialQr.upiId, '');
  const customMethod = await ok(customer, '/settings/payment-methods', { name: 'Gift Card Test' });
  const invalidQr = await request(null, paymentQrPath, { upiId: 'not-a-vpa' }, 'PUT', authorization);
  assert.equal(invalidQr.status, 422);
  await ok(null, paymentQrPath, { upiId: 'restaurant@bank' }, 'PUT', authorization);
  const ownerQr = await ok(customer, '/settings/payment-qr-targets');
  assert.equal(ownerQr.upiId, 'restaurant@bank');
  const otherOwnerQr = await ok(other, '/settings/payment-qr-targets');
  assert.equal(otherOwnerQr.upiId, '');
  assert.equal(customMethod.name, 'Gift Card Test');
  assert.equal((await request(null, path, { plan: 'Starter', status: 'TRIAL', reason: 'Invalid trial' }, 'PUT', authorization)).status, 422);
  await ok(null, path, { plan: 'Starter', status: 'SUSPENDED', reason: 'Test suspension' }, 'PUT', authorization);
  assert.equal((await request(customer, '/auth/me')).status, 403);
  assert.equal((await request(null, '/auth/login', { tenantSlug: tenant.slug, email: tenant.email, password })).status, 403);
  assert.equal((await request(other, '/auth/me')).status, 200);
  await ok(null, path, { plan: 'Starter', status: 'ACTIVE', expiresAt: '2020-01-01T00:00:00Z', reason: 'Test expiry' }, 'PUT', authorization);
  assert.equal((await request(customer, '/auth/me')).status, 403);
  const db = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
  await db.connect();
  const contact = await ok(null, '/platform/contact', undefined, 'GET', authorization);
  const testContact = { email: contact.email || 'support@example.test', phone: contact.phone || '+10000000000' };
  try {
    assert.deepEqual(await ok(null, '/platform/contact',testContact,'PUT',authorization),testContact);
    const expired = await request(null, '/auth/login', { tenantSlug: tenant.slug, email: tenant.email, password });
    assert.equal(expired.status, 403);
    assert.match(expired.data.message, /licence expired/i);
    assert.ok(expired.data.message.includes(testContact.email));
    assert.ok(expired.data.message.includes(testContact.phone));
  } finally {
    await db.query('update platform_contact set email=$1, phone=$2 where singleton and email=$3 and phone=$4',
      [contact.email, contact.phone, testContact.email, testContact.phone]);
    await db.end();
  }
  await ok(null, path, { plan: 'Pro', status: 'ACTIVE', maxBranches: 2, maxUsers: 2, reason: 'Test reactivation' }, 'PUT', authorization);
  const reactivated = await login(tenant.slug, tenant.email, password);
  await ok(reactivated, '/settings/branches', { name: 'Extra branch', address: '' });
  assert.equal((await request(reactivated, '/settings/branches', { name: 'Over the new quota', address: '' })).status, 422);
  const history = await ok(null, path + '/history', undefined, 'GET', authorization);
  assert.deepEqual(history.map(event => event.reason), ['Test reactivation', 'Test expiry', 'Test suspension']);
  assert.equal(history[0].operator_email, platformLogin.email);
  const accounts = await ok(null, path + '/accounts', undefined, 'GET', authorization);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].username, tenant.email);
  assert.equal(accounts[0].password_hash, undefined);
  const accountPath = path + '/accounts/' + accounts[0].id;
  assert.equal((await request(null, accountPath, { active: false, reason: 'Last owner' }, 'PUT', authorization)).status, 422);
  assert.equal((await request(null, '/platform/tenants/' + other.data.tenant.id + '/accounts/' + accounts[0].id,
    { resetPassword: true, reason: 'Wrong tenant' }, 'PUT', authorization)).status, 404);
  await ok(null, path + '/profile', { name: tenant.businessName, address: 'Test address', phone: '12345', taxNumber: 'TEST' }, 'PUT', authorization);
  const profile = await ok(null, path + '/profile', undefined, 'GET', authorization);
  assert.equal(profile.address, 'Test address');
  assert.equal(profile.branch_count, 2);
  const newUsername = 'updated-' + suffix + '@example.test';
  await ok(null, accountPath, { username: newUsername, reason: 'Updated username' }, 'PUT', authorization);
  assert.equal((await request(reactivated, '/auth/me')).status, 401);
  const renamed = await login(tenant.slug, newUsername, password);
  const reset = await ok(null, accountPath, { resetPassword: true, reason: 'Reset requested' }, 'PUT', authorization);
  assert.ok(reset.temporaryPassword.length > 30);
  assert.equal((await request(renamed, '/auth/me')).status, 401);
  const resetOwner = await login(tenant.slug, newUsername, reset.temporaryPassword);
  await ok(resetOwner, '/settings/users', {...extraUser,permissions:['BAR_COUNTER','BAR_RECEIVE','BAR_RETURN','BAR_CONSUME','BAR_CONFIRM']});
  assert.equal((await request(resetOwner, '/settings/users', { ...extraUser, email: 'over-' + extraUser.email })).status, 422);
  const accountAudit = await ok(null, '/platform/audit?tenant=' + id + '&subject=' + accounts[0].id, undefined, 'GET', authorization);
  assert.deepEqual(accountAudit.map(event => event.action), ['ACCOUNT_PASSWORD_RESET', 'ACCOUNT_USERNAME']);
  assert.ok(!JSON.stringify(accountAudit).includes(reset.temporaryPassword));
  const outletId = resetOwner.data.outlets[0].id;
  const category = await ok(resetOwner, '/settings/categories', { outletId, name: 'Test food', department: 'KOT', sortOrder: 0 });
  const item = await ok(resetOwner, '/settings/items', { outletId, categoryId: category.id, name: 'Test snack', description: '',
    price: 50, taxRate: 0, available: true, variants: [], modifiers: [] });
  const table = await ok(resetOwner, '/settings/tables', { outletId, name: 'T1', seats: 4 });
  const { code } = await ok(resetOwner, '/print-device/branches/' + resetOwner.data.outlets[0].branch_id + '/pairing', {});
  await ok(null, '/print-device/pair', { code }, 'POST', { Authorization: 'Bearer ' + code });
  let order = await ok(resetOwner, '/orders', { outletId, serviceMode: 'DINE_IN', tableId: table.id, covers: 2 });
  order = await ok(resetOwner, '/orders/' + order.id + '/items', { version: order.version, menuItemId: item.id, quantity: 1 });
  order = await ok(resetOwner, '/orders/' + order.id + '/send', { version: order.version });
  order = await ok(resetOwner, '/orders/' + order.id + '/bills', { version: order.version });
  assert.ok(order.kots.length && order.bills.length);
  let resetBill = await ok(resetOwner, `/bills/${order.bills[0].id}`);
  resetBill = await ok(resetOwner, `/bills/${resetBill.id}/modify`, {
    version: resetBill.version, reason: 'Reset-range audit fixture', discount: 1,
  });

  // Exercise the destructive date-range reset against an isolated tenant before
  // the tenant itself is removed. Keep the master data and an out-of-range
  // partial receipt so stock and purchase progress can be checked after reset.
  const resetBranchId = resetOwner.data.outlets[0].branch_id;
  const resetOutletId = resetOwner.data.outlets[0].id;
  const inventoryDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
  await inventoryDb.connect();
  try { await inventoryDb.query('update tenants set inventory_enabled=true where id=$1', [id]); }
  finally { await inventoryDb.end(); }
  const resetItem = await ok(resetOwner, '/inventory/items', { name: `Reset stock ${suffix}`, baseUnit: 'piece', active: true });
  await ok(resetOwner, '/inventory/opening-stock/import', { branchId: resetBranchId, rows: [{ name: resetItem.name, baseUnit: 'piece', quantity: 10, unitCost: 1 }] });
  const resetSupplier = await ok(resetOwner, `/inventory/suppliers?branchId=${resetBranchId}`, { name: `Reset supplier ${suffix}`, contactName: '', phone: '', email: '', taxNumber: '', notes: '', active: true }, 'POST');
  // A store receipt posts bottles, while counter consumption only changes ml.
  const bottle = await ok(resetOwner, '/inventory/items', { name: 'Bar 750 '+suffix, baseUnit: 'bottle', bottleMl: 750, minimumBottles: 2, active: true });
  const barDate = new Date(Date.now()+19800000).toISOString().slice(0,10);
  const barPath = '/inventory/bar';
  const barRead = () => ok(resetOwner, barPath+'?branchId='+resetBranchId+'&from='+barDate+'&to='+barDate+'&report=true');
  const barBody = (kind,line,reason='') => ({branchId:resetBranchId,date:barDate,kind,reason,lines:[{itemId:bottle.id,...line}]});
  const barPost = (...args) => ok(resetOwner,barPath,barBody(...args));
  const receiver = await login(tenant.slug,extraUser.email,password);
  assert.equal((await request(receiver,barPath,barBody('ISSUE',{bottles:1}))).status,403);
  assert.equal((await request(receiver,barPath+'?branchId='+resetBranchId+'&from='+barDate+'&to='+barDate+'&report=true')).status,403);
  assert.equal((await request(resetOwner,barPath,barBody('ISSUE',{bottles:1.5}))).status,422);
  const barPO = quantity => ({branchId:resetBranchId,supplierId:resetSupplier.id,notes:'Bar purchase',lines:[{inventoryItemId:bottle.id,quantity,unitCost:100}]});
  assert.equal((await request(resetOwner,'/inventory/purchases',barPO(1.5))).status,422);
  const purchaseBar = await ok(resetOwner,'/inventory/purchases',barPO(5));
  await ok(resetOwner,'/inventory/purchases/'+purchaseBar.id+'/approve',{});
  const bottleLine=(await ok(resetOwner,'/inventory/purchases?branchId='+resetBranchId)).orders.find(p=>p.id===purchaseBar.id).lines[0];
  assert.equal(bottleLine.bottleMl,750);
  await ok(resetOwner,'/inventory/purchases/'+purchaseBar.id+'/receive',{lines:[{purchaseLineId:bottleLine.id,quantity:5}],reference:'Bar delivery',notes:''});
  assert.equal((await request(resetOwner,barPath,barBody('ISSUE',{bottles:6}))).status,409);
  const issueKey={'Idempotency-Key':crypto.randomUUID()};
  for(let i=0;i<2;i++) await ok(resetOwner,barPath,barBody('ISSUE',{bottles:4}),'POST',issueKey);
  const issued=await barRead();
  assert.equal(Number(issued.items[0].store_close),1);
  await ok(receiver,barPath,barBody('RECEIVE',{entryId:issued.entries[0].id}));
  const received=await ok(receiver,barPath+'?branchId='+resetBranchId+'&from='+barDate+'&to='+barDate);
  assert.equal(received.items[0].issued,4);
  for(const field of ['store_close','store_open','minimum_bottles','purchased','supplier_returns','adjustments'])
    assert.ok(!(field in received.items[0]));
  for(const url of ['/inventory','/inventory/movements','/inventory/purchases','/inventory/suppliers','/inventory/consumptions'])
    assert.equal((await request(receiver,url+'?branchId='+resetBranchId)).status,403);
  await ok(receiver,barPath,barBody('RETURN',{bottles:1}));
  await barPost('DRAFT',{consumedMl:1200,wasteMl:30},'Spill');
  assert.equal(Number((await barRead()).items[0].consumed_ml),0);
  assert.equal((await request(resetOwner,barPath,barBody('CONFIRM',{fullBottles:3,looseMl:1,version:1}))).status,409);
  await barPost('CONFIRM',{consumedMl:1200,wasteMl:30,version:1},'Spill');
  assert.equal((await request(resetOwner,barPath,barBody('CONFIRM',{fullBottles:1,looseMl:0,version:1}))).status,409);
  await barPost('EDIT',{countedMl:1000,wasteMl:30,version:2},'Recount after spill');
  const barFinal = await barRead();
  assert.equal(Number(barFinal.items[0].store_close),2);
  assert.equal(Number(barFinal.items[0].consumed_ml),1220);
  assert.equal(Number(barFinal.items[0].waste_ml),30);
  assert.ok(barFinal.entries.find(e=>e.kind==='ISSUE').received_by);
  const confirmedBar=barFinal.entries.find(e=>e.kind==='CLOSE');
  const undo=barBody('UNDO',{version:confirmedBar.version,expectedMl:2250},'Confirmed by mistake');
  const barFixtureDb=new pg.Client({host:databaseUrl.hostname,port:Number(databaseUrl.port||5432),database:databaseUrl.pathname.slice(1),user:env.DB_USERNAME,password:env.DB_PASSWORD});
  await barFixtureDb.connect();
  const fixtureQuery=async(sql,args=[])=>{
    await barFixtureDb.query('begin');
    try {
      await barFixtureDb.query("select set_config('app.tenant_id',$1,true)",[resetOwner.data.tenant.id]);
      const result=await barFixtureDb.query(sql,args);
      await barFixtureDb.query('commit'); return result;
    } catch(error) { await barFixtureDb.query('rollback'); throw error; }
  };
  try {
    const issueId=barFinal.entries.find(e=>e.kind==='ISSUE').id;
    await fixtureQuery('update bar_entries set business_date=business_date+1 where id=$1',[issueId]);
    try { assert.equal((await request(resetOwner,barPath,undo)).status,409,'later activity prevents undo'); }
    finally { await fixtureQuery('update bar_entries set business_date=business_date-1 where id=$1',[issueId]); }
  } finally { await barFixtureDb.end(); }
  assert.equal((await request(resetOwner,barPath,barBody('ISSUE',{bottles:1}))).status,409,'confirmed day-end locks transfers');
  assert.equal((await request(receiver,barPath,undo)).status,403,'undo requires correction permission');
  assert.equal((await request(resetOwner,barPath,{...undo,reason:''})).status,422);
  assert.equal((await request(resetOwner,barPath,{...undo,lines:[{...undo.lines[0],version:0}]})).status,409);
  assert.equal((await request(resetOwner,barPath,{...undo,lines:[{...undo.lines[0],expectedMl:1}]})).status,409);
  const undoRace=await Promise.all([request(resetOwner,barPath,undo),request(resetOwner,barPath,undo)]);
  assert.deepEqual(undoRace.map(r=>r.status).sort(),[200,409],'only one concurrent undo succeeds');
  const reopenedBar=await barRead();
  const openClose=reopenedBar.entries.find(e=>e.kind==='CLOSE');
  assert.equal(openClose.draft,true);
  assert.equal(Number(reopenedBar.items[0].consumed_ml),0);
  assert.equal(Number(reopenedBar.items[0].waste_ml),0);
  assert.equal(reopenedBar.items[0].day_end_confirmed,false);
  assert.equal((await request(resetOwner,barPath,undo)).status,409,'duplicate undo is rejected');
  await barPost('ISSUE',{bottles:1});
  await barPost('RETURN',{bottles:1});
  const transferredClose=(await barRead()).entries.find(e=>e.kind==='CLOSE');
  assert.equal(Number(transferredClose.waste_ml),0,'transfer clears the stale draft count');
  await barPost('CONFIRM',{countedMl:1000,wasteMl:30,version:transferredClose.version},'Reconfirmed after undo');
  const reconfirmed=await barRead();
  assert.equal(reconfirmed.items[0].day_end_confirmed,true);
  assert.equal(Number(reconfirmed.items[0].consumed_ml),1220);
  assert.equal(Number(reconfirmed.items[0].waste_ml),30);
  const stockImport='/inventory/opening-stock/import';
  const importedBottle={name:'Z Reserve '+suffix,baseUnit:'bottle',bottleMl:750,quantity:12,unitCost:650,minimumBottles:3,rowNumber:2};
  const batch={area:'MAIN_BAR',branchId:resetBranchId,rows:[importedBottle]};
  assert.equal((await request(receiver,stockImport,batch)).status,403);
  for(const area of ['BAR_COUNTER','KITCHEN'])
    assert.equal((await request(resetOwner,stockImport,{...batch,area})).status,area==='KITCHEN'?422:400);
  for(const invalid of [{quantity:1.5},{minimumBottles:-1},{bottleMl:750.5},{unitCost:-1},{baseUnit:'ml'}])
    assert.equal((await request(resetOwner,stockImport,{...batch,rows:[{...importedBottle,...invalid}]})).status,invalid.minimumBottles<0||invalid.unitCost<0?400:422);
  const partial={...batch,rows:[importedBottle,{...importedBottle,name:'ZZ bad',quantity:1.5}]};
  assert.equal((await request(resetOwner,stockImport,partial)).status,422);
  assert.ok(!(await barRead()).items.some(i=>i.name===importedBottle.name));
  const importHeaders={'Idempotency-Key':crypto.randomUUID()};
  for(let n=0;n<2;n++) assert.equal((await ok(resetOwner,stockImport,batch,'POST',importHeaders)).imported,1);
  assert.equal((await request(resetOwner,stockImport,batch)).status,409);
  const newStock=(await barRead()).items.find(i=>i.name===importedBottle.name);
  assert.equal(Number(newStock.store_close),12);
  assert.equal(Number(newStock.minimum_bottles),3);
  assert.equal(Number(newStock.issued),0);
  assert.equal(Number(newStock.opening_ml),0);
  const movement=(await ok(resetOwner,'/inventory/movements?branchId='+resetBranchId)).rows.find(m=>m.inventory_item_id===newStock.id);
  assert.equal(Number(movement.unit_cost),650);
  const survivorPurchase = await ok(resetOwner, '/inventory/purchases', { branchId: resetBranchId, supplierId: resetSupplier.id, notes: 'Surviving partial purchase', lines: [{ inventoryItemId: resetItem.id, quantity: 10, unitCost: 2 }] });
  await ok(resetOwner, `/inventory/purchases/${survivorPurchase.id}/approve`, {});
  let survivorLine = (await ok(resetOwner, `/inventory/purchases?branchId=${resetBranchId}`)).orders.find(row => row.id === survivorPurchase.id).lines[0];
  const inRangeReceipt = await ok(resetOwner, `/inventory/purchases/${survivorPurchase.id}/receive`, { lines: [{ purchaseLineId: survivorLine.id, quantity: 4 }], reference: 'RESET-IN-RANGE', notes: '' });
  const keptReceipt = await ok(resetOwner, `/inventory/purchases/${survivorPurchase.id}/receive`, { lines: [{ purchaseLineId: survivorLine.id, quantity: 3 }], reference: 'RESET-OUT-OF-RANGE', notes: '' });
  const resetReturn = await ok(resetOwner, `/inventory/purchases/${survivorPurchase.id}/returns`, { lines: [{ purchaseLineId: survivorLine.id, quantity: 1 }], reference: 'RESET-RETURN', notes: '' });
  await ok(resetOwner, '/inventory/recipes', { outletId: resetOutletId, menuItemId: item.id, active: true, lines: [{ inventoryItemId: resetItem.id, quantity: 1 }] }, 'PUT');
  const resetConsumption = await ok(resetOwner, '/inventory/consumptions', { outletId: resetOutletId, menuItemId: item.id, menuQuantity: 2, note: 'Reset-range consumption', businessAt: '2020-01-02T12:00:00Z' });
  await ok(resetOwner, '/inventory/adjustments', { branchId: resetBranchId, inventoryItemId: resetItem.id, quantity: 1, direction: 'DECREASE', movementType: 'DAMAGE', reason: 'Reset-range damage' });
  const deletedPurchase = await ok(resetOwner, '/inventory/purchases', { branchId: resetBranchId, supplierId: resetSupplier.id, notes: 'Purchase created in reset range', lines: [{ inventoryItemId: resetItem.id, quantity: 2, unitCost: 2 }] });
  await ok(resetOwner, `/inventory/purchases/${deletedPurchase.id}/approve`, {});
  const deletedLine = (await ok(resetOwner, `/inventory/purchases?branchId=${resetBranchId}`)).orders.find(row => row.id === deletedPurchase.id).lines[0];
  const linkedReceipt = await ok(resetOwner, `/inventory/purchases/${deletedPurchase.id}/receive`, { lines: [{ purchaseLineId: deletedLine.id, quantity: 1 }], reference: 'RESET-LINKED-PO', notes: '' });
  const subscription={plan:'Pro',status:'ACTIVE',maxBranches:2,maxUsers:2,reason:'Enable cover for reset test'};
  await ok(null,path,{...subscription,coverChargesEnabled:true},'PUT',authorization);
  const coverChange=(await ok(null,path+'/history',undefined,'GET',authorization))[0];
  assert.equal(coverChange.new_value.cover_charges_enabled,true);
  assert.equal(coverChange.operator_email,platformLogin.email);
  assert.equal((await ok(null,path,subscription,'PUT',authorization)).cover_charges_enabled,true);
  const coverSale={outletId:resetOutletId,customerName:'Reset cover',mobile:'9999999999',amount:30,paymentMethod:'CASH'};
  const resetPass=await ok(resetOwner,'/cover-passes',coverSale);
  const retainedPass=await ok(resetOwner,'/cover-passes',coverSale);
  await ok(resetOwner,'/bills/'+resetBill.id+'/settle',{version:resetBill.version,coverPassCode:retainedPass.pass_code,
    coverPassAmount:1,payments:[{method:'CASH',amount:Number(resetBill.total)-1}]});
  const resetDates = { from: '2020-01-02', to: '2020-01-03' };
  const dateDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
  await dateDb.connect();
  try {
    await dateDb.query('begin');
    await dateDb.query("select set_config('app.tenant_id',$1,true)", [id]);
    await dateDb.query("update cover_passes set created_at='2020-01-02T12:00:00Z' where tenant_id=$1 and id=$2",[id,resetPass.id]);
    const undoAudit=await dateDb.query("select reason,details from audit_log where tenant_id=$1 and entity_id=$2 and action='BAR_UNDO'",[id,confirmedBar.id]);
    assert.equal(undoAudit.rowCount,1,'undo is recorded against the original close');
    assert.equal(undoAudit.rows[0].reason,'Confirmed by mistake');
    assert.ok(undoAudit.rows[0].details.before,'original count is preserved in the audit');
    await dateDb.query("update bar_entries set business_date=case when kind='ISSUE' then date '2020-01-02' else date '2020-01-03' end where tenant_id=$1", [id]);
    await dateDb.query("update orders set created_at='2020-01-02T12:00:00Z' where tenant_id=$1 and id=$2", [id, order.id]);
    await dateDb.query("update audit_log set created_at='2020-01-02T12:00:00Z' where tenant_id=$1 and outlet_id=$2 and (entity_id=$3 or entity_id=$4 or details->>'order_id'=$3::text)", [id, resetOutletId, order.id, resetBill.id]);
    await dateDb.query("update inventory_movements set created_at='2020-01-02T12:00:00Z' where tenant_id=$1 and reference_type='OPENING_IMPORT'", [id]);
    await dateDb.query("update inventory_receipts set received_at='2020-01-02T12:00:00Z' where tenant_id=$1 and id=$2", [id, inRangeReceipt.id]);
    await dateDb.query("update inventory_receipts set received_at='2020-01-04T12:00:00Z' where tenant_id=$1 and id in ($2,$3)", [id, keptReceipt.id, linkedReceipt.id]);
    await dateDb.query("update inventory_purchase_returns set returned_at='2020-01-02T12:00:00Z' where tenant_id=$1 and id=$2", [id, resetReturn.id]);
    await dateDb.query("update inventory_movements set created_at='2020-01-02T12:00:00Z' where tenant_id=$1 and reference_id in ($2,$3,$4)", [id, resetConsumption.id, resetReturn.id, inRangeReceipt.id]);
    await dateDb.query("update inventory_movements set created_at='2020-01-02T12:00:00Z' where tenant_id=$1 and reason='Reset-range damage'", [id]);
    await dateDb.query("update inventory_purchase_orders set created_at='2020-01-02T12:00:00Z' where tenant_id=$1 and id=$2", [id, deletedPurchase.id]);
    await dateDb.query('update tenants set qr_ordering_enabled=true where id=$1', [id]);
    await dateDb.query('commit');
  } catch (error) { await dateDb.query('rollback'); throw error; }
  finally { await dateDb.end(); }
  const billChangesBeforeReset = await ok(resetOwner, `/reports/bill-modifications?outletId=${resetOutletId}&from=2020-01-02&to=2020-01-03`);
  assert.ok(billChangesBeforeReset.rows.some(row => row.entity_id === resetBill.id), 'reset fixture should be visible in bill changes before reset');
  const resetPath = `${path}/transactions/reset`;
  const unsafeReset = await request(null,resetPath,{from:resetDates.from,to:resetDates.from,confirmSlug:tenant.slug,reason:'Verify counter stock protection'},'POST',authorization);
  assert.equal(unsafeReset.status,409);
  const preview = await ok(null, `${path}/transactions/reset-preview?from=${resetDates.from}&to=${resetDates.to}`, undefined, 'GET', authorization);
  assert.equal(preview.coverPasses,1);
  assert.equal(preview.coverRedemptions,1);
  assert.ok(preview.transactionAuditEntries > 0, 'reset preview must count linked transaction audit entries');
  assert.equal(preview.inventory_purchase_orders, 1, `reset preview inventory counters: ${JSON.stringify(preview)}`);
  assert.equal(preview.inventory_purchase_order_lines, 1);
  assert.equal(preview.inventory_receipts, 2, 'a receipt linked to a selected PO is included even if received outside the date range');
  assert.equal(preview.inventory_purchase_returns, 1);
  assert.equal(preview.inventory_purchase_return_lines, 1);
  assert.equal(preview.inventory_consumptions, 1);
  assert.equal(preview.inventory_consumption_lines, 1);
  assert.equal(preview.bar_entries,5);
  assert.ok(preview.inventory_movements >= 8);
  const resetResult = await ok(null, resetPath, { ...resetDates, confirmSlug: tenant.slug, reason: 'Integration test inventory date reset' }, 'POST', authorization);
  assert.equal(resetResult.reset, true);
  const afterCovers=await ok(resetOwner,'/cover-passes?outletId='+resetOutletId);
  assert.equal(afterCovers.length,1);
  assert.equal(afterCovers[0].id,retainedPass.id);
  assert.equal(Number(afterCovers[0].remaining_amount),30);
  const billChangesAfterReset = await ok(resetOwner, `/reports/bill-modifications?outletId=${resetOutletId}&from=2020-01-02&to=2020-01-03`);
  assert.ok(!billChangesAfterReset.rows.some(row => row.entity_id === resetBill.id), 'reset bill modifications must be removed with their transaction');
  const qrCode = await ok(resetOwner, '/qr/codes', { outletId, tableId: table.id });
  const qrToken = new URL(qrCode.url).pathname.split('/').at(-1);
  const guestLogin = await request(null, '/qr/public/' + qrToken + '/session', { name: 'Reset guest', mobile: '9876501234' });
  const guestCookie = guestLogin.headers.getSetCookie().find(v => v.startsWith('pos_qr_guest=')).split(';')[0];
  const rejected = await ok(null, '/qr/public/requests', { type:'ORDER', items:[{menuItemId:item.id,quantity:1}] }, 'POST', { Cookie:guestCookie });
  await ok(resetOwner, '/qr/requests/' + rejected.id, {action:'REJECT',reason:'Reset fixture'});
  const orphanAuditDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
  await orphanAuditDb.connect();
  try {
    await orphanAuditDb.query('begin');
    await orphanAuditDb.query("select set_config('app.tenant_id',$1,true)", [id]);
    await orphanAuditDb.query("insert into audit_log(id,tenant_id,outlet_id,user_id,action,entity_type,entity_id,reason,details,created_at) values($1,$2,$3,$4,'BILL_MODIFY','BILL',$5,'Legacy reset audit fixture',$6::jsonb,'2020-01-02T12:00:00Z')",
      [crypto.randomUUID(), id, resetOutletId, resetOwner.data.user.id, resetBill.id, JSON.stringify({ number: resetBill.bill_number })]);
    await orphanAuditDb.query("update qr_service_requests set created_at='2020-01-02T12:00:00Z' where tenant_id=$1 and id=$2", [id,rejected.id]);
    await orphanAuditDb.query('commit');
  } catch (error) { await orphanAuditDb.query('rollback'); throw error; }
  finally { await orphanAuditDb.end(); }
  const orphanPreview = await ok(null, `${path}/transactions/reset-preview?from=${resetDates.from}&to=${resetDates.to}`, undefined, 'GET', authorization);
  assert.ok(orphanPreview.transactionAuditEntries > 0, 'reset preview must include orphaned bill audit entries from an earlier reset');
  assert.equal(orphanPreview.qrRequests, 1);
  assert.equal(orphanPreview.qrRequestLines, 1);
  const orphanReset = await ok(null, resetPath, { ...resetDates, confirmSlug: tenant.slug, reason: 'Integration test legacy audit cleanup' }, 'POST', authorization);
  assert.equal(orphanReset.orders, 0, 'legacy audit cleanup must work even when the prior reset already removed all orders');
  const repeated = await ok(null, resetPath + '-preview?from=' + resetDates.from + '&to=' + resetDates.to, undefined, 'GET', authorization);
  assert.equal(repeated.qrRequests, 0);
  assert.equal(repeated.qrRequestLines, 0);
  const billChangesAfterOrphanReset = await ok(resetOwner, `/reports/bill-modifications?outletId=${resetOutletId}&from=2020-01-02&to=2020-01-03`);
  assert.ok(!billChangesAfterOrphanReset.rows.some(row => row.entity_id === resetBill.id), 'a repeated reset must clear orphaned bill changes left by the older reset implementation');
  assert.equal(resetResult.inventory_purchase_orders, 1);
  assert.equal(resetResult.inventory_receipts, 2);
  assert.equal(resetResult.inventory_purchase_returns, 1);
  assert.equal(resetResult.inventory_consumptions, 1);
  const resetAuditDb=new pg.Client({host:databaseUrl.hostname,port:Number(databaseUrl.port||5432),database:databaseUrl.pathname.slice(1),user:env.DB_USERNAME,password:env.DB_PASSWORD});
  await resetAuditDb.connect();
  try {
    await resetAuditDb.query('begin');
    await resetAuditDb.query("select set_config('app.tenant_id',$1,true)",[id]);
    const remaining=await resetAuditDb.query("select 1 from audit_log where tenant_id=$1 and entity_type='BAR_ENTRY' and entity_id=$2",[id,confirmedBar.id]);
    assert.equal(remaining.rowCount,0,'selected-date reset removes linked undo audit');
    await resetAuditDb.query('commit');
  } finally { await resetAuditDb.end(); }
  assert.equal(Number((await barRead()).items[0].store_close),5);
  assert.equal(Number((await barRead()).items[0].opening_ml),0);
  const resetStock=(await barRead()).items.find(i=>i.id===newStock.id);
  assert.equal(Number(resetStock.store_close),0);
  assert.equal(resetStock.bottle_ml,750);
  await ok(resetOwner,stockImport,batch);
  const secondBottle = await ok(resetOwner, '/inventory/items', {name:'Smaller 375 '+suffix,baseUnit:'bottle',bottleMl:375,active:true});
  const opening={branchId:resetBranchId,inventoryItemId:secondBottle.id,quantity:2,direction:'INCREASE',movementType:'OPENING',reason:'Initial stock'};
  await ok(resetOwner,'/inventory/adjustments',opening);
  assert.equal((await request(resetOwner,'/inventory/adjustments',opening)).status,409);
  const pair=barBody('ISSUE',{bottles:1});
  pair.lines.push({itemId:secondBottle.id,bottles:3});
  assert.equal((await request(resetOwner,barPath,pair)).status,409);
  assert.equal((await barRead()).entries.length,0,'multi-item batch rolls back all transfers');
  pair.lines[1].bottles=2;
  const race=await Promise.all([request(resetOwner,barPath,pair),request(resetOwner,barPath,pair)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  assert.equal((await barRead()).entries.length,2);
  const tomorrow=new Date(Date.parse(barDate)+86400000).toISOString().slice(0,10);
  const nextDay=await ok(resetOwner,barPath+'?branchId='+resetBranchId+'&from='+tomorrow+'&to='+tomorrow);
  assert.equal(Number(nextDay.items.find(i=>i.id===secondBottle.id).opening_ml),750);
  await barPost('ISSUE',{itemId:newStock.id,bottles:3});
  const afterIssue=(await barRead()).items.find(i=>i.id===newStock.id);
  assert.equal(Number(afterIssue.store_close),9);
  assert.equal(afterIssue.issued*afterIssue.bottle_ml,2250);
  await barPost('ISSUE',{itemId:newStock.id,bottles:9});
  assert.equal((await request(resetOwner,stockImport,batch)).status,409,'zero balance with history cannot be imported twice');
  assert.equal((await request(resetOwner,barPath,barBody('CONFIRM',{fullBottles:0,looseMl:100,expectedMl:0}))).status,409);
  const multi={...importedBottle,name:'Combined loose '+suffix,bottleMl:300,quantity:100};
  await ok(resetOwner,stockImport,{...batch,rows:[multi]});
  const multiId=(await barRead()).items.find(i=>i.name===multi.name).id;
  await barPost('ISSUE',{itemId:multiId,bottles:100});
  const count={itemId:multiId,fullBottles:5,looseMl:600,wasteMl:0,expectedMl:30000};
  for(const invalid of [{...count,consumedMl:1},{...count,looseMl:-1},{...count,fullBottles:1.2},{...count,wasteMl:0.5}]){
    assert.ok([400,422].includes((await request(resetOwner,barPath,barBody('DRAFT',invalid))).status));
  }
  await barPost('DRAFT',count);
  const draft=(await barRead()).entries.find(e=>e.item_id===multiId&&e.draft);
  assert.equal(Number(draft.loose_ml),600);
  assert.equal(Number(draft.counted_ml),2100);
  await barPost('CONFIRM',{itemId:multiId,consumedMl:27900,version:draft.version});
  const posted=(await barRead()).items.find(i=>i.id===multiId);
  assert.equal(Number(posted.consumed_ml),27900);
  assert.equal(Number(posted.loose_ml),600);
  await barPost('EDIT',{...count,version:2,looseMl:601},'Recount');
  await barPost('EDIT',{...count,version:3},'Final count');
  const shiftDb=new pg.Client({host:databaseUrl.hostname,port:Number(databaseUrl.port),database:databaseUrl.pathname.slice(1),user:env.DB_USERNAME,password:env.DB_PASSWORD});
  await shiftDb.connect();
  try {
    await shiftDb.query('begin');
    await shiftDb.query("select set_config('app.tenant_id',$1,true)",[id]);
    await shiftDb.query('update bar_entries set business_date=business_date-1 where tenant_id=$1 and item_id=$2',[id,multiId]);
    await shiftDb.query('commit');
  } finally { await shiftDb.end(); }
  assert.equal((await request(resetOwner,barPath,barBody('RETURN',{itemId:multiId,bottles:6}))).status,409);
  await barPost('RETURN',{itemId:multiId,bottles:5});
  const carried=(await barRead()).items.find(i=>i.id===multiId);
  assert.equal(Number(carried.opening_ml),2100);
  assert.equal(Number(carried.loose_ml),600);
  assert.equal(Number(carried.returned),5);
  const stockAfterReset = await ok(resetOwner, `/inventory?branchId=${resetBranchId}`);
  assert.equal(Number(stockAfterReset.items.find(row => row.id === resetItem.id)?.stock), 3, 'on-hand stock must equal the surviving out-of-range receipt');
  const purchasesAfterReset = await ok(resetOwner, `/inventory/purchases?branchId=${resetBranchId}`);
  assert.ok(!purchasesAfterReset.orders.some(row => row.id === deletedPurchase.id));
  survivorLine = purchasesAfterReset.orders.find(row => row.id === survivorPurchase.id).lines[0];
  assert.equal(Number(survivorLine.received), 3, 'surviving PO received quantity must be rebuilt from remaining receipts');
  assert.equal(purchasesAfterReset.orders.find(row => row.id === survivorPurchase.id).status, 'PARTIAL');
  assert.ok((await ok(resetOwner, `/inventory/consumptions?branchId=${resetBranchId}`)).rows.every(row => row.id !== resetConsumption.id));
  assert.ok((await ok(resetOwner, `/inventory/recipes?outletId=${resetOutletId}`)).recipes.some(row => row.menu_item_id === item.id), 'recipe master must remain');
  assert.ok((await ok(resetOwner, `/inventory/suppliers?branchId=${resetBranchId}`)).suppliers.some(row => row.id === resetSupplier.id), 'supplier master must remain');
  assert.ok((await ok(resetOwner, `/inventory?branchId=${resetBranchId}`)).items.some(row => row.id === resetItem.id), 'inventory item master must remain');
  const catalogAfterReset = await ok(resetOwner, '/catalog?outletId=' + outletId);
  const retainedItem = catalogAfterReset.items.find(row => row.id === item.id);
  assert.ok(retainedItem, 'transaction reset must preserve the menu item');
  assert.equal(retainedItem.available, true);
  assert.equal('vegetarian' in retainedItem, false);
  const auditAfterReset = await ok(null, '/platform/audit?tenant=' + id, undefined, 'GET', authorization);
  assert.ok(auditAfterReset.some(event => event.action === 'TRANSACTION_RESET' && event.reason.includes('inventory POs=1')),
    'reset audit must include inventory transaction totals');
  assert.equal((await request(resetOwner, path, { confirmSlug: tenant.slug }, 'DELETE')).status, 401);
  assert.equal((await request(null, path, { confirmSlug: 'coastal' }, 'DELETE', authorization)).status, 422);
  assert.equal((await request(resetOwner, '/orders/' + order.id)).status, 404, 'the selected order was removed by reset');
  assert.equal((await request(resetOwner, '/auth/me')).status, 200, 'invalid deletion attempts preserve the restaurant');
  const dayUrl='/business-day';
  const dayPath=dayUrl+'?branchId='+resetBranchId+'&details=true';
  const configure={branchId:resetBranchId,action:'SETTINGS',managed:true,closingTime:'03:00',recipient:''};
  assert.equal((await ok(resetOwner,dayPath)).managed,false);
  assert.equal((await request(receiver,dayUrl,configure)).status,403);
  assert.equal((await request(resetOwner,dayUrl,{...configure,closingTime:'27:00'})).status,400);
  assert.equal((await request(receiver,dayUrl+'/test-email?branchId='+resetBranchId,{})).status,403);
  assert.equal((await request(receiver,dayUrl,{action:'RETRY',branchId:resetBranchId,date:barDate})).status,403);
  assert.equal((await request(resetOwner,dayUrl,{...configure,emailEnabled:true,recipient:''})).status,422);
  assert.equal((await request(resetOwner,dayUrl,{...configure,emailEnabled:true,recipient:'bad-address'})).status,422);
  const savedContacts=await ok(resetOwner,dayUrl,{...configure,emailEnabled:false,recipient:'first@example.test, second@example.test, FIRST@example.test'});
  assert.equal(savedContacts.recipient,'first@example.test, second@example.test');
  assert.equal(savedContacts.email_enabled,false);
  assert.equal((await ok(receiver,dayPath)).recipient,undefined);
  const closed=await ok(resetOwner,dayUrl,configure);
  assert.equal(closed.active,false);
  const startDay={branchId:resetBranchId,action:'START',date:closed.next_date};
  const sale={outletId:resetOutletId,serviceMode:'TAKEAWAY',covers:1};
  assert.equal((await request(resetOwner,'/orders',sale)).status,409);
  assert.equal((await request(resetOwner,'/inventory/adjustments',{...opening,movementType:'FOUND'})).status,409);
  assert.equal((await request(receiver,dayUrl,startDay)).status,403);
  assert.equal((await ok(null,'/qr/public/'+qrToken)).ordering_closed,true);
  assert.equal((await request(null,'/qr/public/requests',{type:'ORDER',items:[{menuItemId:item.id,quantity:1}]},'POST',{Cookie:guestCookie})).status,409);
  denied(await request(resetOwner,'/cover-passes',coverSale),[409]);
  const starts=await Promise.all([request(resetOwner,dayUrl,startDay),request(resetOwner,dayUrl,startDay)]);
  assert.deepEqual(starts.map(r=>r.status).sort(),[200,409]);
  const active=await ok(resetOwner,dayPath);
  assert.equal(active.active,true);
  await ok(resetOwner,'/cover-passes',coverSale);
  const afterCollection=await ok(resetOwner,dayPath);
  assert.equal(Number(afterCollection.summary.collected),Number(active.summary.collected)+30);
  assert.equal((await ok(null,'/qr/public/'+qrToken)).ordering_closed,false);
  assert.equal((await request(receiver,dayUrl,{...startDay,action:'CLOSE'})).status,403);
  await ok(resetOwner,'/orders',sale);
  const saleBody={outletId,customerName:'Carry test',customerPhone:'',items:[{name:'Service',quantity:1,rate:125}]};
  const carryBill=await ok(resetOwner,'/open-bills',saleBody);
  const collect='/bills/'+carryBill.id+'/settle';
  const payment={version:carryBill.version,cashTendered:125,payments:[{method:'CASH',amount:125}]};
  const early=await ok(resetOwner,dayUrl,{...startDay,action:'CLOSE'});
  assert.equal(early.active,false);
  assert.equal((await request(resetOwner,collect,payment)).status,409);
  assert.equal((await request(resetOwner,'/open-bills',saleBody)).status,409);
  assert.equal((await request(resetOwner,dayUrl,{...startDay,action:'CLOSE'})).status,409);
  const otherBranch=resetOwner.data.branches.find(b=>b.id!==resetBranchId);
  assert.equal((await ok(resetOwner,dayUrl+'?branchId='+otherBranch.id)).managed,false);
  assert.equal((await request(resetOwner,'/orders',sale)).status,409);
  const reopened=await ok(resetOwner,dayUrl,{...startDay,date:early.next_date});
  assert.equal(reopened.business_date,tomorrow);
  assert.equal(new Date(Date.parse(reopened.deadline)+19800000).toISOString().slice(0,16),new Date(Date.parse(tomorrow)+86400000).toISOString().slice(0,10)+'T03:00');
  assert.equal(reopened.may_start,false);
  await ok(resetOwner,collect,payment);
  const daily=(type,day)=>ok(resetOwner,'/reports/'+type+'?outletId='+outletId+'&from='+day+'&to='+day);
  assert.ok((await daily('open-bills',barDate)).rows.some(row=>row.id===carryBill.id));
  assert.ok(!(await daily('open-bills',tomorrow)).rows.some(row=>row.id===carryBill.id));
  assert.equal(Number((await daily('daily-sales',tomorrow)).rows[0].total),125);
  assert.equal((await daily('daily-sales',tomorrow)).rows[0].date,tomorrow);
  let nightOrder=await ok(resetOwner,'/orders',{outletId,serviceMode:'DINE_IN',tableId:table.id,covers:1});
  nightOrder=await ok(resetOwner,'/orders/'+nightOrder.id+'/items',{version:nightOrder.version,menuItemId:item.id,quantity:1});
  nightOrder=await ok(resetOwner,'/orders/'+nightOrder.id+'/send',{version:nightOrder.version});
  const receiving=await ok(resetOwner,'/settings/tables',{outletId,name:'Night transfer',seats:2});
  await ok(resetOwner,'/orders/'+nightOrder.id+'/transfer-items',{version:nightOrder.version,tableId:receiving.id,reason:'Night shift move',items:[{itemId:nightOrder.items[0].id,quantity:1}]});
  assert.equal((await daily('item-transfers',tomorrow)).rows.length,1);
  assert.ok((await daily('kot-register',tomorrow)).rows.some(row=>row.order_id===nightOrder.id));
  await ok(resetOwner,'/inventory/adjustments',{...opening,movementType:'FOUND'});
  assert.ok((await ok(resetOwner,'/inventory/movements?branchId='+resetBranchId+'&from='+tomorrow+'&to='+tomorrow)).rows.some(m=>m.business_date===tomorrow));
  assert.equal((await ok(resetOwner,'/business-day?branchId='+resetBranchId)).business_date,tomorrow);
  const dateShift=new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
  await dateShift.connect();
  try{
    await dateShift.query('begin');
    await dateShift.query("select set_config('app.tenant_id',$1,true)",[id]);
    await dateShift.query("insert into branch_days(tenant_id,branch_id,business_date,opened_at,opened_by,deadline,closed_at,closed_by) values($1,$2,'2020-01-02','2020-01-02T10:00:00+05:30','QA','2020-01-03T03:00:00+05:30','2020-01-03T03:00:00+05:30','Automatic')",[id,resetBranchId]);
    const cutoff=await dateShift.query("select pos_day($1,$2,t,'Asia/Kolkata')::text as business_date from unnest(array['2020-01-03T00:00+05:30','2020-01-03T01:00+05:30','2020-01-03T02:59:59+05:30','2020-01-03T03:00+05:30']::timestamptz[]) t",[id,outletId]);
    assert.deepEqual(cutoff.rows.map(r=>r.business_date),['2020-01-02','2020-01-02','2020-01-02','2020-01-03']);
    await dateShift.query("update branch_days set deadline=clock_timestamp() where tenant_id=$1 and branch_id=$2 and closed_at is null",[id,resetBranchId]);
    await dateShift.query('commit');
  }finally{await dateShift.end();}
  assert.equal((await request(resetOwner,'/orders',sale)).status,409);
  let late;
  for(let n=0;n<40;n++){
    late=await ok(resetOwner,dayPath);
    if(late.history[0].closed_at)break;
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  assert.equal(late.history[0].closed_by,'Automatic');
  assert.equal(late.active,false);
  const adminCounts=day=>ok(null,resetPath+'-preview?from='+day+'&to='+day,undefined,'GET',authorization);
  const beforeDay=await adminCounts(barDate);
  const nightCounts=await adminCounts(tomorrow);
  assert.equal(nightCounts.businessDays,1);
  assert.equal(nightCounts.openBusinessDays,0);
  assert.equal(nightCounts.businessDayEvents,1);
  assert.equal(beforeDay.businessDayEvents,2);
  assert.equal(nightCounts.kots,1);
  assert.equal(nightCounts.orders,2);
  assert.equal(nightCounts.bills,0);
  assert.ok(nightCounts.inventory_movements>0);
  assert.ok(beforeDay.bills>0 && beforeDay.payments>0);
  const confirmAdmin={confirmSlug:tenant.slug,reason:'QA managed business day'};
  assert.equal((await ok(null,path+'/numbering/reset',confirmAdmin,'POST',authorization)).reset,true);
  assert.deepEqual(await adminCounts(tomorrow),nightCounts);
  const dayReset=await ok(null,resetPath,{...confirmAdmin,from:tomorrow,to:tomorrow},'POST',authorization);
  assert.equal(dayReset.reset,true);
  assert.equal(dayReset.businessDays,1);
  assert.equal(dayReset.businessDayEvents,1);
  assert.equal((await daily('item-transfers',tomorrow)).rows.length,0);
  const cleared=await adminCounts(tomorrow);
  for(const key of ['orders','bills','kots','payments','inventory_movements','printJobs','transactionAuditEntries'])assert.equal(cleared[key],0,key);
  assert.deepEqual(await adminCounts(barDate),beforeDay);
  const kept=await ok(resetOwner,dayPath);
  assert.equal(kept.managed,true);
  assert.equal(kept.active,false);
  assert.equal(cleared.businessDays,0);
  assert.equal(cleared.businessDayEvents,0);
  assert.deepEqual(kept.history.map(h=>h.business_date),[barDate,'2020-01-02']);
  assert.equal(kept.next_date,tomorrow);
  assert.equal(kept.recipient,configure.recipient);
  assert.equal(kept.closing_time,'03:00');
  assert.equal((await request(resetOwner,dayUrl,{...startDay,date:late.next_date})).status,409);
  const resetDay=day=>ok(null,resetPath,{...confirmAdmin,from:day,to:day},'POST',authorization);
  assert.equal((await resetDay(tomorrow)).businessDays,0);
  // The earlier stock fixture moved an issue (but not its opening stock) to yesterday.
  // A partial reset must roll back day history along with the invalid stock changes.
  const conflict=await request(null,resetPath,{...confirmAdmin,from:barDate,to:barDate},'POST',authorization);
  assert.equal(conflict.status,409);
  assert.deepEqual(await adminCounts(barDate),beforeDay);
  const yesterdayDay=new Date(Date.parse(barDate)-86400000).toISOString().slice(0,10);
  const manualReset=await ok(null,resetPath,{...confirmAdmin,from:yesterdayDay,to:barDate},'POST',authorization);
  assert.equal(manualReset.businessDayEvents,2);
  assert.equal(manualReset.businessDays,1);
  assert.equal((await adminCounts(barDate)).businessDays,0);
  const fresh=await ok(resetOwner,dayUrl,startDay);
  assert.equal(fresh.active,true);
  assert.equal((await adminCounts(barDate)).openBusinessDays,1);
  assert.equal((await resetDay(barDate)).openBusinessDays,1);
  assert.equal((await request(resetOwner,'/orders',sale)).status,409);
  const restarted=await ok(resetOwner,dayUrl,startDay);
  assert.equal(restarted.active,true);
  assert.equal(restarted.closing_time,'03:00');
  assert.deepEqual(restarted.history.map(h=>h.business_date),[barDate,'2020-01-02']);
  assert.equal((await resetDay('2020-01-02')).businessDays,1);
  const unaffected=await ok(resetOwner,dayPath);
  assert.equal(unaffected.active,true);
  assert.equal(unaffected.history.length,1);
  assert.equal(unaffected.recipient,configure.recipient);
  await ok(resetOwner,'/orders',sale);
  // Counter stock corrections are absolute balances, audited separately from store transfers.
  const counterBottle=await ok(resetOwner,'/inventory/items',{name:'Counter import '+suffix,baseUnit:'bottle',bottleMl:750,minimumBottles:0,active:true});
  const counterPath='/inventory/bar/counter-stock';
  const counterSnapshot=()=>ok(resetOwner,counterPath+'?branchId='+resetBranchId);
  const counterLine=(snap,fullBottles,looseMl)=>({itemId:counterBottle.id,revision:snap.items.find(i=>i.itemId===counterBottle.id).revision,bottleMl:750,fullBottles,looseMl});
  const initialCounter=await counterSnapshot();
  const counterBatch={branchId:resetBranchId,date:initialCounter.date,reason:'Physical count correction',lines:[counterLine(initialCounter,3,200)]};
  assert.equal((await request(receiver,counterPath+'?branchId='+resetBranchId)).status,403);
  denied(await request(other,counterPath+'?branchId='+resetBranchId),[403,404]);
  assert.equal((await request(resetOwner,counterPath+'/preview',{...counterBatch,lines:[counterLine(initialCounter,3,750)]})).status,422);
  assert.equal((await request(resetOwner,counterPath+'/preview',{...counterBatch,lines:[{...counterBatch.lines[0],bottleMl:700}]})).status,422);
  assert.equal((await request(resetOwner,counterPath+'/preview',{...counterBatch,lines:[...counterBatch.lines,...counterBatch.lines]})).status,422);
  const counterPreview=await ok(resetOwner,counterPath+'/preview',counterBatch);
  assert.equal(counterPreview.changes[0].beforeMl,0);
  assert.equal(counterPreview.changes[0].afterMl,2450);
  assert.equal((await counterSnapshot()).items.find(i=>i.itemId===counterBottle.id).totalMl,0,'preview does not write');
  const counterKey={'Idempotency-Key':crypto.randomUUID()};
  for(let n=0;n<2;n++) assert.equal((await ok(resetOwner,counterPath,counterBatch,'POST',counterKey)).saved,1);
  assert.equal((await request(resetOwner,counterPath,counterBatch)).status,409,'stale revision rejected');
  const afterCounter=(await counterSnapshot()).items.find(i=>i.itemId===counterBottle.id);
  assert.equal(afterCounter.totalMl,2450);
  assert.equal(afterCounter.fullBottles,3);
  assert.equal(afterCounter.looseMl,200);
  const counterReport=(await barRead());
  assert.equal(Number(counterReport.items.find(i=>i.id===counterBottle.id).counter_adjustment_ml),2450);
  assert.equal(Number(counterReport.items.find(i=>i.id===counterBottle.id).store_close),0,'Main Bar stays unchanged');
  assert.equal(counterReport.counterAdjustments.filter(r=>r.item_id===counterBottle.id).length,1);
  await barPost('CONFIRM',{itemId:counterBottle.id,consumedMl:300,expectedMl:2450,version:0});
  const afterConsume=(await counterSnapshot()).items.find(i=>i.itemId===counterBottle.id);
  assert.equal(afterConsume.totalMl,2150,'day-end uses adjusted balance');
  assert.equal(afterConsume.looseMl,650);
  assert.equal((await request(resetOwner,counterPath,{...counterBatch,lines:[counterLine(await counterSnapshot(),4,0)]})).status,409,'confirmed day-end cannot be overwritten');
  const counterResetPreview=await ok(null,path+'/transactions/reset-preview?from='+barDate+'&to='+barDate,undefined,'GET',authorization);
  assert.equal(counterResetPreview.bar_counter_adjustments,1);
  const counterReset=await resetDay(barDate);
  assert.equal(counterReset.bar_counter_adjustments,1);
  assert.equal((await counterSnapshot()).items.find(i=>i.itemId===counterBottle.id).totalMl,0,'date reset restores counter balance');
  assert.deepEqual(await ok(null, path, { confirmSlug: tenant.slug }, 'DELETE', authorization), { deleted: true });
  assert.equal((await request(null, path, { confirmSlug: tenant.slug }, 'DELETE', authorization)).status, 404);
  assert.equal((await request(resetOwner, '/auth/me')).status, 401);
  assert.equal((await request(null, '/auth/login', { tenantSlug: tenant.slug, email: newUsername, password: reset.temporaryPassword })).status, 401);
  assert.equal((await request(other, '/auth/me')).status, 200);
  assert.ok(!(await ok(null, '/platform/tenants', undefined, 'GET', authorization)).some(row => row.id === id));
  const verificationDb = new pg.Client({ host: databaseUrl.hostname, port: Number(databaseUrl.port || 5432), database: databaseUrl.pathname.slice(1), user: env.DB_USERNAME, password: env.DB_PASSWORD });
  await verificationDb.connect();
  try {
    await verificationDb.query('begin');
    await verificationDb.query("select set_config('app.tenant_id',$1,true)", [id]);
    const { rows } = await verificationDb.query("select quote_ident(table_name) as name from information_schema.columns where table_schema='public' and column_name='tenant_id'");
    assert.ok(rows.length > 20);
    for (const { name } of rows) {
      assert.equal((await verificationDb.query(`select 1 from ${name} where tenant_id=$1 limit 1`, [id])).rowCount, 0, name);
    }
    await verificationDb.query('rollback');
  } finally { await verificationDb.end(); }
  await ok(null, '/platform/logout', {}, 'POST', authorization);
  assert.equal((await request(null, '/platform/tenants', undefined, 'GET', authorization)).status, 401);
});
