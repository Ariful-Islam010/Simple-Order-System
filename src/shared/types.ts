export interface Product {
  id: string;
  name: string;
  brand: string;
  category: string;
  colorway: string;
  priceBdt: number;
  stock: number;
  initialStock: number;
  badge: string;
  accentColor: string;
  description: string;
}

export interface CreateOrderRequest {
  checkoutSessionId: string;
  productId: string;
  shoeSize: string;
  quantity: number;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  shippingAddress: string;
}

export interface OrderRecord {
  id: string;
  idempotencyKey: string;
  checkoutSessionId: string;
  productId: string;
  productName: string;
  shoeSize: string;
  quantity: number;
  unitPriceBdt: number;
  totalBdt: number;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  shippingAddress: string;
  status: 'CONFIRMED';
  createdAt: string;
}

export type AuditOutcome =
  | 'CREATED'
  | 'IDEMPOTENT_REPLAY'
  | 'CONCURRENT_IN_FLIGHT'
  | 'SESSION_DUPLICATE'
  | 'PAYLOAD_MISMATCH'
  | 'OUT_OF_STOCK'
  | 'VALIDATION_ERROR';

export interface AuditLogEntry {
  id: number;
  idempotencyKey: string;
  checkoutSessionId: string | null;
  outcome: AuditOutcome;
  httpStatus: number;
  orderId: string | null;
  message: string;
  latencyMs: number;
  simulatedDelayMs: number;
  createdAt: string;
}

export interface CreateOrderResponse {
  status: 'created' | 'idempotent_replay';
  deduplicated: boolean;
  protectionLayer: string;
  message: string;
  order: OrderRecord;
  remainingStock: number;
}

export interface ApiErrorResponse {
  error: string;
  code:
    | 'MISSING_IDEMPOTENCY_KEY'
    | 'INVALID_IDEMPOTENCY_KEY'
    | 'VALIDATION_ERROR'
    | 'CONCURRENT_REQUEST_IN_FLIGHT'
    | 'IDEMPOTENCY_PAYLOAD_MISMATCH'
    | 'CHECKOUT_SESSION_ALREADY_COMPLETED'
    | 'PRODUCT_NOT_FOUND'
    | 'INSUFFICIENT_STOCK'
    | 'INTERNAL_ERROR';
  message: string;
  existingOrder?: OrderRecord;
  retryAfterMs?: number;
}
