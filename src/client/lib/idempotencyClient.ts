import type { ApiErrorResponse, CreateOrderRequest, CreateOrderResponse, OrderRecord } from '../../shared/types.js';

const STORAGE_KEY = 'soleguard_active_checkout_v1';

export interface PersistedCheckoutState {
  idempotencyKey: string;
  checkoutSessionId: string;
  completedOrder: OrderRecord | null;
}

function generateToken(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function createFreshCheckoutTokens(): PersistedCheckoutState {
  const next: PersistedCheckoutState = {
    idempotencyKey: generateToken('idem'),
    checkoutSessionId: generateToken('sess'),
    completedOrder: null
  };
  saveCheckoutTokens(next);
  return next;
}

export function loadCheckoutTokens(): PersistedCheckoutState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return createFreshCheckoutTokens();
    }
    const parsed = JSON.parse(raw) as Partial<PersistedCheckoutState>;
    if (!parsed.idempotencyKey || !parsed.checkoutSessionId) {
      return createFreshCheckoutTokens();
    }
    return {
      idempotencyKey: parsed.idempotencyKey,
      checkoutSessionId: parsed.checkoutSessionId,
      completedOrder: parsed.completedOrder ?? null
    };
  } catch {
    return createFreshCheckoutTokens();
  }
}

export function saveCheckoutTokens(state: PersistedCheckoutState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in restricted environments.
  }
}

// Single-flight promise registry guarantees at most one active HTTP POST per Idempotency-Key
// inside the client runtime even if multiple UI handlers fire synchronously.
const inFlightRequests = new Map<string, Promise<SubmitOrderResult>>();

export type SubmitOrderResult =
  | { ok: true; httpStatus: number; data: CreateOrderResponse }
  | { ok: false; httpStatus: number; error: ApiErrorResponse };

export async function submitOrderIdempotent(
  idempotencyKey: string,
  payload: CreateOrderRequest,
  simulatedDelayMs: number
): Promise<SubmitOrderResult> {
  const existing = inFlightRequests.get(idempotencyKey);
  if (existing) {
    return existing;
  }

  const requestPromise = (async (): Promise<SubmitOrderResult> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey
    };

    if (simulatedDelayMs > 0) {
      headers['X-Simulate-Slow-Network-Ms'] = String(simulatedDelayMs);
    }

    const response = await fetch('/api/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    });

    const json = (await response.json()) as CreateOrderResponse | ApiErrorResponse;
    if (response.ok) {
      return {
        ok: true,
        httpStatus: response.status,
        data: json as CreateOrderResponse
      };
    }

    return {
      ok: false,
      httpStatus: response.status,
      error: json as ApiErrorResponse
    };
  })().finally(() => {
    inFlightRequests.delete(idempotencyKey);
  });

  inFlightRequests.set(idempotencyKey, requestPromise);
  return requestPromise;
}

export interface StressTestBurstItem {
  requestIndex: number;
  mode: 'SAME_IDEMPOTENCY_KEY' | 'ROTATED_KEY_SAME_SESSION';
  httpStatus: number;
  outcome: string;
  orderId: string | null;
  elapsedMs: number;
}

export async function runBackendConcurrencyBurst(
  idempotencyKey: string,
  payload: CreateOrderRequest,
  simulatedDelayMs: number
): Promise<StressTestBurstItem[]> {
  const attempts = Array.from({ length: 5 }, (_, idx) => {
    const isRotatedKey = idx === 4;
    const keyForAttempt = isRotatedKey ? `${idempotencyKey}_retry` : idempotencyKey;
    const mode: StressTestBurstItem['mode'] = isRotatedKey
      ? 'ROTATED_KEY_SAME_SESSION'
      : 'SAME_IDEMPOTENCY_KEY';

    const started = performance.now();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': keyForAttempt
    };
    if (simulatedDelayMs > 0) {
      headers['X-Simulate-Slow-Network-Ms'] = String(simulatedDelayMs);
    }

    return fetch('/api/orders', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload)
    }).then(async (res): Promise<StressTestBurstItem> => {
      const elapsedMs = Math.round(performance.now() - started);
      const body = (await res.json()) as Partial<CreateOrderResponse & ApiErrorResponse>;
      return {
        requestIndex: idx + 1,
        mode,
        httpStatus: res.status,
        outcome: body.status ?? body.code ?? 'UNKNOWN',
        orderId: body.order?.id ?? body.existingOrder?.id ?? null,
        elapsedMs
      };
    });
  });

  return Promise.all(attempts);
}
