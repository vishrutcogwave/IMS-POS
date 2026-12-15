import { randomUUID } from 'node:crypto';

const orders = new WeakMap();

// Use a free local table and cancel only the order created by this test.
export async function createLocalFloorOrder(page) {
  const sessionResponse = await page.request.get('/api/auth/me');
  if (!sessionResponse.ok()) throw new Error('Local UI session is unavailable');
  const session = await sessionResponse.json();
  const outlet = session.outlets[0];
  const headers = { 'X-CSRF-Token': session.csrfToken, Origin: new URL(page.url()).origin };
  const catalogResponse = await page.request.get(`/api/catalog?outletId=${outlet.id}`);
  if (!catalogResponse.ok()) throw new Error('Cannot load local catalog');
  const catalog = await catalogResponse.json();
  const draftsResponse = await page.request.get(`/api/orders?outletId=${outlet.id}&status=DRAFT`);
  if (!draftsResponse.ok()) throw new Error('Cannot load local drafts');
  const drafts = await draftsResponse.json();
  const table = catalog.tables.find(t => !t.active_order_id && !t.active_order_count && !drafts.some(d => d.table_id === t.id));
  const item = catalog.items.find(i => i.available && catalog.categories.some(c => c.id === i.category_id && c.available));
  if (!table || !item) throw new Error('Local UI tests need a free table and an available menu item');
  async function post(path, data) {
    const response = await page.request.post(`/api${path}`, { data, headers: { ...headers, 'Idempotency-Key': randomUUID() } });
    if (!response.ok()) throw new Error(`Local fixture ${path} failed (${response.status()})`);
    return response.json();
  }
  let order = await post('/orders', { outletId: outlet.id, serviceMode: 'DINE_IN', tableId: table.id, covers: 1 });
  orders.set(page, { id: order.id, post });
  order = await post(`/orders/${order.id}/items`, { version: order.version, menuItemId: item.id, quantity: 1 });
  return order;
}

export async function cleanLocalFloorOrder(page) {
  const fixture = orders.get(page);
  if (!fixture) return;
  const response = await page.request.get(`/api/orders/${fixture.id}`);
  if (!response.ok()) throw new Error('Cannot read local fixture order for cleanup');
  const order = await response.json();
  if (!['CANCELLED', 'SETTLED'].includes(order.status)) {
    await fixture.post(`/orders/${order.id}/cancel`, { version: order.version, reason: 'UI test cleanup' });
  }
  orders.delete(page);
}
