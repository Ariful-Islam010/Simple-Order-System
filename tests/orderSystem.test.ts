import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { createApp } from '../src/server/app.js';
import { createDatabase } from '../src/server/db.js';
import type { CreateOrderRequest, CreateOrderResponse } from '../src/shared/types.js';

function makeOrderPayload(overrides: Partial<CreateOrderRequest> = {}): CreateOrderRequest {
  return {
    checkoutSessionId: 'sess_test_0001_abcd1234',
    productId: 'shoe-airstride-pro',
    shoeSize: 'EU 42',
    quantity: 1,
    customerName: 'Ariful Islam',
    customerEmail: 'ariful@example.com',
    customerPhone: '+8801712345678',
    shippingAddress: 'Road 11, Banani, Dhaka 1213',
    ...overrides
  };
}

describe('Simple Order System — Idempotency & Concurrency Suite', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = createDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  it('serves health check and seeded footwear inventory', async () => {
    const app = createApp({ db });

    const health = await request(app).get('/api/health').expect(200);
    assert.equal(health.body.status, 'ok');
    assert.equal(health.body.db, 'connected');

    const catalog = await request(app).get('/api/products').expect(200);
    assert.equal(catalog.body.products.length, 4);
    assert.equal(catalog.body.products[0].stock, 12);
  });

  it('rejects requests missing or using malformed Idempotency-Key', async () => {
    const app = createApp({ db });

    const missing = await request(app)
      .post('/api/orders')
      .send(makeOrderPayload())
      .expect(400);
    assert.equal(missing.body.code, 'MISSING_IDEMPOTENCY_KEY');

    const invalid = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', 'bad key!')
      .send(makeOrderPayload())
      .expect(400);
    assert.equal(invalid.body.code, 'INVALID_IDEMPOTENCY_KEY');
  });

  it('replays identical sequential retries without creating duplicate orders or double-deducting stock', async () => {
    const app = createApp({ db });
    const payload = makeOrderPayload();
    const key = 'idem_sequential_test_001';

    const first = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send(payload)
      .expect(201);

    const firstBody = first.body as CreateOrderResponse;
    assert.equal(firstBody.status, 'created');
    assert.equal(firstBody.deduplicated, false);
    assert.equal(firstBody.remainingStock, 11);

    const replay = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send(payload)
      .expect(200);

    const replayBody = replay.body as CreateOrderResponse;
    assert.equal(replayBody.status, 'idempotent_replay');
    assert.equal(replayBody.deduplicated, true);
    assert.equal(replayBody.order.id, firstBody.order.id);
    assert.equal(replayBody.remainingStock, 11);
    assert.equal(replay.headers['x-idempotent-replay'], 'true');

    const ordersRes = await request(app).get('/api/orders').expect(200);
    assert.equal(ordersRes.body.orders.length, 1);
  });

  it('rejects Idempotency-Key reuse when payload differs', async () => {
    const app = createApp({ db });
    const key = 'idem_mismatch_test_002';

    await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send(makeOrderPayload({ quantity: 1 }))
      .expect(201);

    const tampered = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send(makeOrderPayload({ quantity: 2 }))
      .expect(409);

    assert.equal(tampered.body.code, 'IDEMPOTENCY_PAYLOAD_MISMATCH');
  });

  it('creates exactly ONE order when 8 parallel requests arrive simultaneously on a slow network', async () => {
    const app = createApp({ db });
    const payload = makeOrderPayload({ checkoutSessionId: 'sess_burst_race_003' });
    const key = 'idem_burst_race_003';

    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        request(app)
          .post('/api/orders')
          .set('Idempotency-Key', key)
          .set('X-Simulate-Slow-Network-Ms', '250')
          .send(payload)
      )
    );

    const created = responses.filter((r) => r.status === 201);
    const blockedInFlight = responses.filter((r) => r.status === 409);

    assert.equal(created.length, 1, 'Exactly one request must succeed with 201 Created');
    assert.equal(blockedInFlight.length, 7, 'All 7 concurrent duplicates must be blocked with 409');

    const catalog = await request(app).get('/api/products').expect(200);
    const orderedShoe = catalog.body.products.find(
      (p: { id: string }) => p.id === 'shoe-airstride-pro'
    );
    assert.equal(orderedShoe.stock, 11, 'Stock must be decremented by exactly 1 pair');

    const ordersRes = await request(app).get('/api/orders').expect(200);
    assert.equal(ordersRes.body.orders.length, 1);

    // Follow-up retry after completion must replay the single order
    const postBurstRetry = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', key)
      .send(payload)
      .expect(200);

    assert.equal(postBurstRetry.body.order.id, created[0].body.order.id);
  });

  it('blocks duplicate checkout even if client rotates Idempotency-Key for the same checkoutSessionId', async () => {
    const app = createApp({ db });
    const sessionId = 'sess_rotated_key_guard_004';

    const first = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', 'idem_original_key_004a')
      .send(makeOrderPayload({ checkoutSessionId: sessionId }))
      .expect(201);

    const second = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', 'idem_rotated_key_004b')
      .send(makeOrderPayload({ checkoutSessionId: sessionId }))
      .expect(409);

    assert.equal(second.body.code, 'CHECKOUT_SESSION_ALREADY_COMPLETED');
    assert.equal(second.body.existingOrder.id, first.body.order.id);

    const sessionLookup = await request(app)
      .get(`/api/orders/session/${sessionId}`)
      .expect(200);
    assert.equal(sessionLookup.body.order.id, first.body.order.id);
  });

  it('rejects insufficient stock cleanly without locking the key permanently', async () => {
    const app = createApp({ db });

    // Reduce stock to 1 manually in DB to test out-of-stock boundary
    db.prepare("UPDATE products SET stock = 1 WHERE id = 'shoe-apexcourt-88'").run();

    const fail = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', 'idem_stock_boundary_005')
      .send(
        makeOrderPayload({
          checkoutSessionId: 'sess_stock_boundary_005',
          productId: 'shoe-apexcourt-88',
          quantity: 2
        })
      )
      .expect(409);

    assert.equal(fail.body.code, 'INSUFFICIENT_STOCK');

    // Same key can now succeed for quantity = 1
    const ok = await request(app)
      .post('/api/orders')
      .set('Idempotency-Key', 'idem_stock_boundary_005')
      .send(
        makeOrderPayload({
          checkoutSessionId: 'sess_stock_boundary_005',
          productId: 'shoe-apexcourt-88',
          quantity: 1
        })
      )
      .expect(201);

    assert.equal(ok.body.remainingStock, 0);
  });
});
