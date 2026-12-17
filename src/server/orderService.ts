import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type {
  ApiErrorResponse,
  CreateOrderRequest,
  CreateOrderResponse,
  OrderRecord
} from '../shared/types.js';
import {
  inImmediateTransaction,
  mapOrderRow,
  mapProductRow,
  recordAuditLog
} from './db.js';

const LOCK_TTL_MS = 30_000;
const MAX_SIMULATED_DELAY_MS = 4_000;

export const createOrderSchema = z.object({
  checkoutSessionId: z.string().trim().min(8).max(128),
  productId: z.string().trim().min(1).max(80),
  shoeSize: z.string().trim().min(1).max(16),
  quantity: z.number().int().min(1).max(5),
  customerName: z.string().trim().min(2).max(100),
  customerEmail: z.string().trim().email().max(150),
  customerPhone: z.string().trim().min(6).max(30),
  shippingAddress: z.string().trim().min(5).max(300)
});

export function computePayloadHash(input: CreateOrderRequest): string {
  const canonical = {
    checkoutSessionId: input.checkoutSessionId,
    productId: input.productId,
    shoeSize: input.shoeSize,
    quantity: input.quantity,
    customerName: input.customerName.trim(),
    customerEmail: input.customerEmail.trim().toLowerCase(),
    customerPhone: input.customerPhone.trim(),
    shippingAddress: input.shippingAddress.trim()
  };

  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

export function clampSimulatedDelay(rawHeader: string | undefined): number {
  if (!rawHeader) return 0;
  const parsed = Number(rawHeader);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(Math.floor(parsed), MAX_SIMULATED_DELAY_MS);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ServiceResult {
  httpStatus: number;
  body: CreateOrderResponse | ApiErrorResponse;
  headers?: Record<string, string>;
}

type LockClaimResult =
  | { kind: 'ACQUIRED' }
  | { kind: 'REPLAY'; responseStatus: number; responseBody: CreateOrderResponse; orderId: string }
  | { kind: 'PAYLOAD_MISMATCH'; orderId: string | null }
  | { kind: 'IN_FLIGHT' }
  | { kind: 'SESSION_ALREADY_COMPLETED'; existingOrder: OrderRecord };

function releaseInProgressLock(db: DatabaseSync, idempotencyKey: string): void {
  db.prepare("DELETE FROM idempotency_keys WHERE idempotency_key = ? AND status = 'IN_PROGRESS'").run(
    idempotencyKey
  );
}

export async function processCreateOrder(
  db: DatabaseSync,
  params: {
    idempotencyKey: string | undefined;
    rawBody: unknown;
    simulatedDelayMs: number;
  }
): Promise<ServiceResult> {
  const startedAt = Date.now();
  const { idempotencyKey, rawBody, simulatedDelayMs } = params;

  const key = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
  if (!key) {
    recordAuditLog(db, {
      idempotencyKey: 'MISSING',
      checkoutSessionId: null,
      outcome: 'VALIDATION_ERROR',
      httpStatus: 400,
      orderId: null,
      message: 'Rejected request missing required Idempotency-Key header.',
      latencyMs: Date.now() - startedAt,
      simulatedDelayMs
    });
    return {
      httpStatus: 400,
      body: {
        error: 'Bad Request',
        code: 'MISSING_IDEMPOTENCY_KEY',
        message: 'Idempotency-Key header is required to protect against duplicate orders.'
      }
    };
  }

  if (key.length < 8 || key.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(key)) {
    recordAuditLog(db, {
      idempotencyKey: key.slice(0, 40),
      checkoutSessionId: null,
      outcome: 'VALIDATION_ERROR',
      httpStatus: 400,
      orderId: null,
      message: 'Rejected malformed Idempotency-Key header.',
      latencyMs: Date.now() - startedAt,
      simulatedDelayMs
    });
    return {
      httpStatus: 400,
      body: {
        error: 'Bad Request',
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Idempotency-Key must be 8-128 alphanumeric, hyphen, or underscore characters.'
      }
    };
  }

  const parsed = createOrderSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const detail = firstIssue ? `${firstIssue.path.join('.')}: ${firstIssue.message}` : 'Invalid order payload.';
    recordAuditLog(db, {
      idempotencyKey: key,
      checkoutSessionId: null,
      outcome: 'VALIDATION_ERROR',
      httpStatus: 400,
      orderId: null,
      message: `Validation error: ${detail}`,
      latencyMs: Date.now() - startedAt,
      simulatedDelayMs
    });
    return {
      httpStatus: 400,
      body: {
        error: 'Validation Error',
        code: 'VALIDATION_ERROR',
        message: detail
      }
    };
  }

  const payload = parsed.data;
  const payloadHash = computePayloadHash(payload);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Phase 1: Atomically claim idempotency lock or detect replay / race condition.
  const claim = inImmediateTransaction<LockClaimResult>(db, () => {
    const existingKey = db
      .prepare('SELECT * FROM idempotency_keys WHERE idempotency_key = ?')
      .get(key) as Record<string, unknown> | undefined;

    if (existingKey) {
      const status = String(existingKey.status);
      const storedHash = String(existingKey.payload_hash);

      if (storedHash !== payloadHash) {
        return {
          kind: 'PAYLOAD_MISMATCH',
          orderId: existingKey.order_id ? String(existingKey.order_id) : null
        };
      }

      if (status === 'COMPLETED' && existingKey.response_body) {
        const parsedBody = JSON.parse(String(existingKey.response_body)) as CreateOrderResponse;
        const latestProduct = db
          .prepare('SELECT stock FROM products WHERE id = ?')
          .get(parsedBody.order.productId) as { stock: number } | undefined;

        const replayBody: CreateOrderResponse = {
          ...parsedBody,
          status: 'idempotent_replay',
          deduplicated: true,
          protectionLayer: 'Backend Idempotency Store + SHA-256 Payload Match',
          message: 'Duplicate request intercepted. Returning original confirmed order without charging or deducting stock again.',
          remainingStock: latestProduct ? Number(latestProduct.stock) : parsedBody.remainingStock
        };

        return {
          kind: 'REPLAY',
          responseStatus: 200,
          responseBody: replayBody,
          orderId: String(existingKey.order_id ?? parsedBody.order.id)
        };
      }

      const lockedUntil = Number(existingKey.locked_until);
      if (status === 'IN_PROGRESS' && lockedUntil > nowMs) {
        return { kind: 'IN_FLIGHT' };
      }

      // Expired stale lock: reclaim safely.
      db.prepare(
        `UPDATE idempotency_keys
         SET checkout_session_id = ?, payload_hash = ?, status = 'IN_PROGRESS', locked_until = ?, updated_at = ?
         WHERE idempotency_key = ?`
      ).run(payload.checkoutSessionId, payloadHash, nowMs + LOCK_TTL_MS, nowIso, key);
      return { kind: 'ACQUIRED' };
    }

    // Secondary defense: even if client lost or rotated Idempotency-Key, check Checkout Session ID.
    const existingSessionOrder = db
      .prepare('SELECT * FROM orders WHERE checkout_session_id = ?')
      .get(payload.checkoutSessionId) as Record<string, unknown> | undefined;

    if (existingSessionOrder) {
      return {
        kind: 'SESSION_ALREADY_COMPLETED',
        existingOrder: mapOrderRow(existingSessionOrder)
      };
    }

    db.prepare(
      `INSERT INTO idempotency_keys (
        idempotency_key, checkout_session_id, payload_hash, status, locked_until, created_at, updated_at
      ) VALUES (?, ?, ?, 'IN_PROGRESS', ?, ?, ?)`
    ).run(key, payload.checkoutSessionId, payloadHash, nowMs + LOCK_TTL_MS, nowIso, nowIso);

    return { kind: 'ACQUIRED' };
  });

  if (claim.kind === 'REPLAY') {
    recordAuditLog(db, {
      idempotencyKey: key,
      checkoutSessionId: payload.checkoutSessionId,
      outcome: 'IDEMPOTENT_REPLAY',
      httpStatus: 200,
      orderId: claim.orderId,
      message: 'Replayed confirmed order from idempotency cache (0 extra stock deducted).',
      latencyMs: Date.now() - startedAt,
      simulatedDelayMs
    });
    return {
      httpStatus: 200,
      body: claim.responseBody,
      headers: {
        'X-Idempotent-Replay': 'true',
        'Idempotency-Key': key
      }
    };
  }

  if (claim.kind === 'IN_FLIGHT') {
    recordAuditLog(db, {
      idempotencyKey: key,
      checkoutSessionId: payload.checkoutSessionId,
      outcome: 'CONCURRENT_IN_FLIGHT',
      httpStatus: 409,
      orderId: null,
      message: 'Blocked parallel duplicate request while first request was still processing.',
      latencyMs: Date.now() - startedAt,
      simulatedDelayMs
    });
    return {
      httpStatus: 409,
      headers: { 'Retry-After': '1', 'Idempotency-Key': key },
      body: {
        error: 'Conflict',
        code: 'CONCURRENT_REQUEST_IN_FLIGHT',
        message: 'An identical order request is currently being processed. Duplicate submission blocked.',
        retryAfterMs: 1000
      }
    };
  }

  if (claim.kind === 'PAYLOAD_MISMATCH') {
    recordAuditLog(db, {
      idempotencyKey: key,
      checkoutSessionId: payload.checkoutSessionId,
      outcome: 'PAYLOAD_MISMATCH',
      httpStatus: 409,
      orderId: claim.orderId,
      message: 'Rejected request: Idempotency-Key reused with modified payload.',
      latencyMs: Date.now() - startedAt,
      simulatedDelayMs
    });
    return {
      httpStatus: 409,
      headers: { 'Idempotency-Key': key },
      body: {
        error: 'Conflict',
        code: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
        message: 'This Idempotency-Key was already used with a different order payload.'
      }
    };
  }

  if (claim.kind === 'SESSION_ALREADY_COMPLETED') {
    recordAuditLog(db, {
      idempotencyKey: key,
      checkoutSessionId: payload.checkoutSessionId,
      outcome: 'SESSION_DUPLICATE',
      httpStatus: 409,
      orderId: claim.existingOrder.id,
      message: 'Blocked duplicate checkout session even though a new Idempotency-Key was sent.',
      latencyMs: Date.now() - startedAt,
      simulatedDelayMs
    });
    return {
      httpStatus: 409,
      headers: { 'Idempotency-Key': key },
      body: {
        error: 'Conflict',
        code: 'CHECKOUT_SESSION_ALREADY_COMPLETED',
        message: 'This checkout session already completed an order. Start a new checkout session to place another order.',
        existingOrder: claim.existingOrder
      }
    };
  }

  // Phase 2: Simulate slow network / payment gateway round-trip while lock is held.
  if (simulatedDelayMs > 0) {
    await sleep(simulatedDelayMs);
  }

  // Phase 3: Atomically decrement inventory, create order, and persist idempotency result.
  try {
    const finalized = inImmediateTransaction<ServiceResult>(db, (): ServiceResult => {
      // Re-check checkout session inside final commit transaction to guard cross-key race conditions.
      const racedSessionOrder = db
        .prepare('SELECT * FROM orders WHERE checkout_session_id = ?')
        .get(payload.checkoutSessionId) as Record<string, unknown> | undefined;

      if (racedSessionOrder) {
        releaseInProgressLock(db, key);
        const existingOrder = mapOrderRow(racedSessionOrder);
        return {
          httpStatus: 409,
          headers: { 'Idempotency-Key': key },
          body: {
            error: 'Conflict',
            code: 'CHECKOUT_SESSION_ALREADY_COMPLETED',
            message: 'Concurrent checkout session race prevented. Returning original confirmed order reference.',
            existingOrder
          }
        };
      }

      const productRow = db
        .prepare('SELECT * FROM products WHERE id = ?')
        .get(payload.productId) as Record<string, unknown> | undefined;

      if (!productRow) {
        releaseInProgressLock(db, key);
        return {
          httpStatus: 404,
          body: {
            error: 'Not Found',
            code: 'PRODUCT_NOT_FOUND',
            message: `Product '${payload.productId}' does not exist.`
          }
        };
      }

      const product = mapProductRow(productRow);

      const stockUpdate = db
        .prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?')
        .run(payload.quantity, product.id, payload.quantity);

      if (Number(stockUpdate.changes) !== 1) {
        releaseInProgressLock(db, key);
        return {
          httpStatus: 409,
          body: {
            error: 'Conflict',
            code: 'INSUFFICIENT_STOCK',
            message: `Only ${product.stock} pair(s) remaining for ${product.name}.`
          }
        };
      }

      const orderId = `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const createdAt = new Date().toISOString();
      const totalBdt = product.priceBdt * payload.quantity;
      const remainingStock = product.stock - payload.quantity;

      db.prepare(
        `INSERT INTO orders (
          id, idempotency_key, checkout_session_id, payload_hash,
          product_id, product_name, shoe_size, quantity, unit_price_bdt, total_bdt,
          customer_name, customer_email, customer_phone, shipping_address, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
      ).run(
        orderId,
        key,
        payload.checkoutSessionId,
        payloadHash,
        product.id,
        product.name,
        payload.shoeSize,
        payload.quantity,
        product.priceBdt,
        totalBdt,
        payload.customerName,
        payload.customerEmail,
        payload.customerPhone,
        payload.shippingAddress,
        createdAt
      );

      const orderRecord: OrderRecord = {
        id: orderId,
        idempotencyKey: key,
        checkoutSessionId: payload.checkoutSessionId,
        productId: product.id,
        productName: product.name,
        shoeSize: payload.shoeSize,
        quantity: payload.quantity,
        unitPriceBdt: product.priceBdt,
        totalBdt,
        customerName: payload.customerName,
        customerEmail: payload.customerEmail,
        customerPhone: payload.customerPhone,
        shippingAddress: payload.shippingAddress,
        status: 'CONFIRMED',
        createdAt
      };

      const responseBody: CreateOrderResponse = {
        status: 'created',
        deduplicated: false,
        protectionLayer: 'Atomic DB Transaction + Unique Key + Stock Lock',
        message: 'Order confirmed and inventory reserved exactly once.',
        order: orderRecord,
        remainingStock
      };

      db.prepare(
        `UPDATE idempotency_keys
         SET status = 'COMPLETED', response_status = 201, response_body = ?, order_id = ?, updated_at = ?
         WHERE idempotency_key = ?`
      ).run(JSON.stringify(responseBody), orderId, createdAt, key);

      return {
        httpStatus: 201,
        headers: {
          'X-Idempotent-Replay': 'false',
          'Idempotency-Key': key
        },
        body: responseBody
      };
    });

    const latencyMs = Date.now() - startedAt;
    if (finalized.httpStatus === 201) {
      const successBody = finalized.body as CreateOrderResponse;
      recordAuditLog(db, {
        idempotencyKey: key,
        checkoutSessionId: payload.checkoutSessionId,
        outcome: 'CREATED',
        httpStatus: 201,
        orderId: successBody.order.id,
        message: `Created ${successBody.order.id} (${successBody.order.quantity}x ${successBody.order.productName}).`,
        latencyMs,
        simulatedDelayMs
      });
    } else {
      const errBody = finalized.body as ApiErrorResponse;
      recordAuditLog(db, {
        idempotencyKey: key,
        checkoutSessionId: payload.checkoutSessionId,
        outcome:
          errBody.code === 'INSUFFICIENT_STOCK'
            ? 'OUT_OF_STOCK'
            : errBody.code === 'CHECKOUT_SESSION_ALREADY_COMPLETED'
              ? 'SESSION_DUPLICATE'
              : 'VALIDATION_ERROR',
        httpStatus: finalized.httpStatus,
        orderId: errBody.existingOrder?.id ?? null,
        message: errBody.message,
        latencyMs,
        simulatedDelayMs
      });
    }

    return finalized;
  } catch (err) {
    try {
      releaseInProgressLock(db, key);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}
