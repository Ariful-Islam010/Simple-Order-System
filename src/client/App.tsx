import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  Layers,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Wifi,
  Zap
} from 'lucide-react';
import type {
  AuditLogEntry,
  CreateOrderRequest,
  OrderRecord,
  Product
} from '../shared/types.js';
import { ShoeArtwork } from './components/ShoeArtwork.js';
import {
  createFreshCheckoutTokens,
  loadCheckoutTokens,
  runBackendConcurrencyBurst,
  saveCheckoutTokens,
  submitOrderIdempotent,
  type PersistedCheckoutState,
  type StressTestBurstItem
} from './lib/idempotencyClient.js';

const SHOE_SIZES = ['EU 40', 'EU 41', 'EU 42', 'EU 43', 'EU 44'];

function formatBdt(amount: number): string {
  return `৳${amount.toLocaleString('en-US')}`;
}

function outcomeBadgeClass(outcome: AuditLogEntry['outcome']): string {
  switch (outcome) {
    case 'CREATED':
      return 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20';
    case 'IDEMPOTENT_REPLAY':
      return 'bg-blue-50 text-blue-700 ring-1 ring-blue-600/20';
    case 'CONCURRENT_IN_FLIGHT':
    case 'SESSION_DUPLICATE':
    case 'PAYLOAD_MISMATCH':
      return 'bg-amber-50 text-amber-800 ring-1 ring-amber-600/20';
    default:
      return 'bg-rose-50 text-rose-700 ring-1 ring-rose-600/20';
  }
}

export function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [healthStatus, setHealthStatus] = useState<'checking' | 'healthy' | 'offline'>('checking');

  const [tokens, setTokens] = useState<PersistedCheckoutState>(() => loadCheckoutTokens());
  const [selectedProductId, setSelectedProductId] = useState<string>('shoe-airstride-pro');
  const [shoeSize, setShoeSize] = useState<string>('EU 42');
  const [quantity, setQuantity] = useState<number>(1);

  const [customerName, setCustomerName] = useState<string>('Ariful Islam');
  const [customerEmail, setCustomerEmail] = useState<string>('ariful.islam@example.com');
  const [customerPhone, setCustomerPhone] = useState<string>('+880 1712-345678');
  const [shippingAddress, setShippingAddress] = useState<string>(
    'House 24, Road 11, Banani, Dhaka 1213'
  );

  const [simulatedDelayMs, setSimulatedDelayMs] = useState<number>(2500);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isBurstRunning, setIsBurstRunning] = useState<boolean>(false);

  // Synchronous ref lock prevents same-tick double-clicks before React commits state updates.
  const submitLockRef = useRef<boolean>(false);

  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'info' | 'warning' | 'error';
    title: string;
    detail: string;
  } | null>(null);

  const [clientBlockedClicks, setClientBlockedClicks] = useState<number>(0);
  const [burstResults, setBurstResults] = useState<StressTestBurstItem[] | null>(null);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) ?? products[0] ?? null,
    [products, selectedProductId]
  );

  const refreshServerState = useCallback(async () => {
    try {
      const [healthRes, productsRes, ordersRes] = await Promise.all([
        fetch('/api/health'),
        fetch('/api/products'),
        fetch('/api/orders')
      ]);

      if (!healthRes.ok || !productsRes.ok || !ordersRes.ok) {
        setHealthStatus('offline');
        return;
      }

      const productsJson = (await productsRes.json()) as { products: Product[] };
      const ordersJson = (await ordersRes.json()) as {
        orders: OrderRecord[];
        auditLogs: AuditLogEntry[];
      };

      setProducts(productsJson.products);
      setOrders(ordersJson.orders);
      setAuditLogs(ordersJson.auditLogs);
      setHealthStatus('healthy');
    } catch {
      setHealthStatus('offline');
    }
  }, []);

  useEffect(() => {
    void refreshServerState();
  }, [refreshServerState]);

  // Recover order if user reloaded mid-flight during a slow network request.
  useEffect(() => {
    if (tokens.completedOrder) return;
    let cancelled = false;

    fetch(`/api/orders/session/${encodeURIComponent(tokens.checkoutSessionId)}`)
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { order: OrderRecord };
        const updated: PersistedCheckoutState = {
          ...tokens,
          completedOrder: data.order
        };
        saveCheckoutTokens(updated);
        setTokens(updated);
        setStatusBanner({
          tone: 'info',
          title: 'Session Recovered After Reload',
          detail: `Order ${data.order.id} was already confirmed on the server for this checkout session.`
        });
      })
      .catch(() => {
        // No existing order for this session yet.
      });

    return () => {
      cancelled = true;
    };
  }, [tokens]);

  const buildOrderPayload = useCallback((): CreateOrderRequest | null => {
    if (!selectedProduct) return null;
    return {
      checkoutSessionId: tokens.checkoutSessionId,
      productId: selectedProduct.id,
      shoeSize,
      quantity,
      customerName,
      customerEmail,
      customerPhone,
      shippingAddress
    };
  }, [
    selectedProduct,
    tokens.checkoutSessionId,
    shoeSize,
    quantity,
    customerName,
    customerEmail,
    customerPhone,
    shippingAddress
  ]);

  const handlePlaceOrder = useCallback(async () => {
    // Frontend Layer 1: Synchronous ref lock blocks rapid clicks before UI re-renders.
    if (submitLockRef.current) {
      setClientBlockedClicks((prev) => prev + 1);
      setStatusBanner({
        tone: 'info',
        title: 'Frontend Guard Intercepted Duplicate Click',
        detail:
          'Synchronous client lock stopped a double-tap before dispatching a duplicate network request.'
      });
      return;
    }

    if (tokens.completedOrder) {
      setClientBlockedClicks((prev) => prev + 1);
      setStatusBanner({
        tone: 'info',
        title: 'Order Already Confirmed for This Session',
        detail: `Showing confirmed order ${tokens.completedOrder.id}. Click "Start New Order" to place another.`
      });
      return;
    }

    const payload = buildOrderPayload();
    if (!payload) return;

    submitLockRef.current = true;
    setIsSubmitting(true);
    setStatusBanner(null);

    try {
      const result = await submitOrderIdempotent(tokens.idempotencyKey, payload, simulatedDelayMs);

      if (result.ok) {
        const updated: PersistedCheckoutState = {
          ...tokens,
          completedOrder: result.data.order
        };
        saveCheckoutTokens(updated);
        setTokens(updated);

        setStatusBanner({
          tone: result.data.deduplicated ? 'info' : 'success',
          title: result.data.deduplicated
            ? 'Idempotent Replay — Only 1 Order Exists'
            : 'Order Confirmed (1 Pair Reserved)',
          detail: result.data.message
        });
      } else if (result.error.existingOrder) {
        const updated: PersistedCheckoutState = {
          ...tokens,
          completedOrder: result.error.existingOrder
        };
        saveCheckoutTokens(updated);
        setTokens(updated);

        setStatusBanner({
          tone: 'warning',
          title: 'Backend Session Guard Blocked Duplicate',
          detail: result.error.message
        });
      } else {
        setStatusBanner({
          tone: 'error',
          title: result.error.error,
          detail: result.error.message
        });
      }

      await refreshServerState();
    } catch {
      setStatusBanner({
        tone: 'error',
        title: 'Network Error',
        detail: 'Request failed before receiving response. Your Idempotency-Key is preserved for safe retry.'
      });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  }, [tokens, buildOrderPayload, simulatedDelayMs, refreshServerState]);

  const handleSimulateDoubleClick = useCallback(() => {
    void handlePlaceOrder();
    window.setTimeout(() => {
      void handlePlaceOrder();
    }, 15);
  }, [handlePlaceOrder]);

  const handleBackendConcurrencyBurst = useCallback(async () => {
    const payload = buildOrderPayload();
    if (!payload || isBurstRunning) return;

    setIsBurstRunning(true);
    setBurstResults(null);

    try {
      const results = await runBackendConcurrencyBurst(
        tokens.idempotencyKey,
        payload,
        simulatedDelayMs
      );
      setBurstResults(results);

      const createdCount = results.filter((r) => r.httpStatus === 201).length;
      const confirmedId = results.find((r) => r.orderId)?.orderId ?? null;

      if (confirmedId) {
        const res = await fetch(`/api/orders/session/${encodeURIComponent(tokens.checkoutSessionId)}`);
        if (res.ok) {
          const data = (await res.json()) as { order: OrderRecord };
          const updated: PersistedCheckoutState = {
            ...tokens,
            completedOrder: data.order
          };
          saveCheckoutTokens(updated);
          setTokens(updated);
        }
      }

      setStatusBanner({
        tone: 'success',
        title: `5x Parallel API Burst Completed — ${createdCount} Order Created`,
        detail:
          'Frontend guards were bypassed intentionally. Backend atomic SQLite locks, Idempotency-Key, and Checkout-Session-ID ensured at-most-once execution.'
      });

      await refreshServerState();
    } finally {
      setIsBurstRunning(false);
    }
  }, [buildOrderPayload, isBurstRunning, tokens, simulatedDelayMs, refreshServerState]);

  const handleStartNewCheckout = useCallback(() => {
    const fresh = createFreshCheckoutTokens();
    setTokens(fresh);
    setBurstResults(null);
    setStatusBanner({
      tone: 'info',
      title: 'New Checkout Session Ready',
      detail: 'Generated a fresh Idempotency-Key and Checkout-Session-ID for a new order.'
    });
  }, []);

  const handleResetDemo = useCallback(async () => {
    await fetch('/api/demo/reset', { method: 'POST' });
    const fresh = createFreshCheckoutTokens();
    setTokens(fresh);
    setBurstResults(null);
    setClientBlockedClicks(0);
    setStatusBanner({
      tone: 'info',
      title: 'Demo State Reset',
      detail: 'Restored initial sneaker inventory, cleared orders, and generated fresh checkout tokens.'
    });
    await refreshServerState();
  }, [refreshServerState]);

  const totalPrice = selectedProduct ? selectedProduct.priceBdt * quantity : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white shadow-sm">
              <ShoppingBag className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold tracking-tight text-slate-900">SoleGuard</span>
                <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 ring-1 ring-blue-600/20">
                  Idempotent Order System
                </span>
              </div>
              <p className="text-xs text-slate-500">
                7-Layer Frontend + Backend Duplicate Order Protection
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700">
              <span
                className={`h-2 w-2 rounded-full ${
                  healthStatus === 'healthy'
                    ? 'bg-emerald-500'
                    : healthStatus === 'checking'
                      ? 'bg-amber-400'
                      : 'bg-rose-500'
                }`}
              />
              <span>
                {healthStatus === 'healthy'
                  ? 'API & SQLite WAL Online'
                  : healthStatus === 'checking'
                    ? 'Connecting...'
                    : 'API Offline'}
              </span>
            </div>

            <button
              type="button"
              onClick={handleResetDemo}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-slate-100 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Demo
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        {/* Guarantee Banner */}
        <section className="mb-6 rounded-2xl border border-slate-200 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 p-5 text-white shadow-sm">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
            <div className="max-w-2xl">
              <div className="mb-1.5 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-400/30">
                <ShieldCheck className="h-3.5 w-3.5" />
                Exactly-Once Order Guarantee
              </div>
              <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
                Slow network or double-tap? You still get exactly one pair.
              </h1>
              <p className="mt-1 text-sm text-slate-300">
                Protected by synchronous client locks, persistent checkout tokens, atomic SQLite
                <code className="mx-1 rounded bg-white/10 px-1.5 py-0.5 text-xs text-blue-200">
                  BEGIN IMMEDIATE
                </code>
                locks, SHA-256 payload fingerprinting, and database{' '}
                <code className="rounded bg-white/10 px-1.5 py-0.5 text-xs text-blue-200">
                  UNIQUE
                </code>{' '}
                constraints.
              </p>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-center sm:min-w-[330px]">
              <div className="rounded-xl bg-white/10 px-3 py-2.5 backdrop-blur-xs">
                <div className="text-lg font-bold text-white">{orders.length}</div>
                <div className="text-[11px] font-medium text-slate-300">Confirmed Orders</div>
              </div>
              <div className="rounded-xl bg-white/10 px-3 py-2.5 backdrop-blur-xs">
                <div className="text-lg font-bold text-emerald-300">
                  {auditLogs.filter((l) => l.outcome !== 'CREATED' && l.outcome !== 'VALIDATION_ERROR').length +
                    clientBlockedClicks}
                </div>
                <div className="text-[11px] font-medium text-slate-300">Duplicates Blocked</div>
              </div>
              <div className="rounded-xl bg-white/10 px-3 py-2.5 backdrop-blur-xs">
                <div className="text-lg font-bold text-blue-300">{simulatedDelayMs}ms</div>
                <div className="text-[11px] font-medium text-slate-300">Network Latency</div>
              </div>
            </div>
          </div>
        </section>

        {/* Status Feedback Banner */}
        {statusBanner && (
          <div
            role="status"
            className={`mb-6 flex items-start gap-3 rounded-xl border p-4 shadow-xs ${
              statusBanner.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                : statusBanner.tone === 'warning'
                  ? 'border-amber-200 bg-amber-50 text-amber-950'
                  : statusBanner.tone === 'error'
                    ? 'border-rose-200 bg-rose-50 text-rose-950'
                    : 'border-blue-200 bg-blue-50 text-blue-950'
            }`}
          >
            {statusBanner.tone === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
            ) : statusBanner.tone === 'warning' || statusBanner.tone === 'error' ? (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            ) : (
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" />
            )}
            <div className="text-sm">
              <div className="font-semibold">{statusBanner.title}</div>
              <p className="mt-0.5 opacity-90">{statusBanner.detail}</p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Column: Catalog + Checkout + Verification Lab */}
          <div className="space-y-6 lg:col-span-7">
            {/* Step 1: Select Shoe */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">1. Choose Your Footwear</h2>
                  <p className="text-xs text-slate-500">
                    Inventory is decremented atomically inside a serialized database transaction.
                  </p>
                </div>
                <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">
                  {products.length} Models
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                {products.map((product) => {
                  const isSelected = selectedProduct?.id === product.id;
                  const outOfStock = product.stock === 0;

                  return (
                    <button
                      key={product.id}
                      type="button"
                      disabled={outOfStock || Boolean(tokens.completedOrder)}
                      onClick={() => setSelectedProductId(product.id)}
                      className={`group relative flex flex-col rounded-xl border p-3.5 text-left transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                        isSelected
                          ? 'border-blue-600 bg-blue-50/40 ring-2 ring-blue-600/20'
                          : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                          {product.brand}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            outOfStock
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20'
                          }`}
                        >
                          {outOfStock ? 'Out of Stock' : `${product.stock} pairs left`}
                        </span>
                      </div>

                      <div className="my-2 flex h-24 items-center justify-center rounded-lg bg-slate-50 p-2">
                        <ShoeArtwork accentColor={product.accentColor} className="h-20 w-full" />
                      </div>

                      <div className="font-bold text-slate-900">{product.name}</div>
                      <div className="text-xs text-slate-500">{product.colorway}</div>
                      <div className="mt-2 flex items-center justify-between">
                        <span className="text-sm font-extrabold text-slate-900">
                          {formatBdt(product.priceBdt)}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                          {product.badge}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Step 2: Checkout Details & Slow Network Controls */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">2. Checkout & Delivery</h2>
                  <p className="text-xs text-slate-500">
                    Protected by an active session lock + immutable Idempotency-Key.
                  </p>
                </div>

                {/* Network Delay Simulator */}
                <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-1">
                  <Wifi className="ml-1.5 h-3.5 w-3.5 text-slate-500" />
                  <button
                    type="button"
                    onClick={() => setSimulatedDelayMs(0)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                      simulatedDelayMs === 0
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Fast (0ms)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSimulatedDelayMs(2500)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition cursor-pointer ${
                      simulatedDelayMs === 2500
                        ? 'bg-amber-500 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Slow Net (2.5s)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Shoe Size
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {SHOE_SIZES.map((size) => (
                      <button
                        key={size}
                        type="button"
                        disabled={Boolean(tokens.completedOrder)}
                        onClick={() => setShoeSize(size)}
                        className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer disabled:opacity-60 ${
                          shoeSize === size
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {size}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Quantity (Pairs)
                  </label>
                  <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-1">
                    {[1, 2, 3].map((qty) => (
                      <button
                        key={qty}
                        type="button"
                        disabled={Boolean(tokens.completedOrder)}
                        onClick={() => setQuantity(qty)}
                        className={`rounded-md px-3 py-1 text-xs font-semibold transition cursor-pointer disabled:opacity-60 ${
                          quantity === qty
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {qty} {qty === 1 ? 'Pair' : 'Pairs'}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Customer Name
                  </label>
                  <input
                    type="text"
                    value={customerName}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Email Address
                  </label>
                  <input
                    type="email"
                    value={customerEmail}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Phone Number
                  </label>
                  <input
                    type="text"
                    value={customerPhone}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">
                    Delivery Address
                  </label>
                  <input
                    type="text"
                    value={shippingAddress}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15 focus:outline-none disabled:bg-slate-50"
                  />
                </div>
              </div>

              {/* Order Summary + Primary CTA */}
              <div className="mt-5 flex flex-col items-stretch justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:flex-row sm:items-center">
                <div>
                  <div className="text-xs font-medium text-slate-500">
                    {selectedProduct ? `${quantity}x ${selectedProduct.name} (${shoeSize})` : 'Loading...'}
                  </div>
                  <div className="text-xl font-extrabold text-slate-900">{formatBdt(totalPrice)}</div>
                </div>

                {tokens.completedOrder ? (
                  <button
                    type="button"
                    onClick={handleStartNewCheckout}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-slate-800 cursor-pointer"
                  >
                    <RefreshCw className="h-4 w-4" />
                    Start New Order
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handlePlaceOrder}
                    disabled={!selectedProduct || selectedProduct.stock < quantity || isSubmitting}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-6 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-blue-400 cursor-pointer"
                  >
                    {isSubmitting ? (
                      <>
                        <Clock className="h-4 w-4 animate-spin" />
                        Processing Safely...
                      </>
                    ) : (
                      <>
                        <Lock className="h-4 w-4" />
                        Place Order — {formatBdt(totalPrice)}
                      </>
                    )}
                  </button>
                )}
              </div>
            </section>

            {/* Step 3: Interactive Stress-Test Lab */}
            <section className="rounded-2xl border border-indigo-200/80 bg-gradient-to-br from-indigo-50/70 via-white to-blue-50/50 p-5 shadow-xs">
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wide text-indigo-700 uppercase">
                    <Sparkles className="h-3.5 w-3.5" />
                    Verification Lab (Frontend + Backend Proof)
                  </div>
                  <h3 className="mt-0.5 text-base font-bold text-slate-900">
                    Try Breaking It — Prove Only 1 Order Is Created
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Simulate a panicking customer double-clicking or bypass the UI entirely to fire 5
                    concurrent API calls at the exact same millisecond.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={handleSimulateDoubleClick}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-800 shadow-xs transition hover:bg-slate-50 cursor-pointer"
                >
                  <Zap className="h-3.5 w-3.5 text-amber-500" />
                  Simulate UI Double-Click (2x)
                </button>

                <button
                  type="button"
                  disabled={isBurstRunning || !selectedProduct}
                  onClick={handleBackendConcurrencyBurst}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
                >
                  <Layers className="h-3.5 w-3.5 text-blue-300" />
                  {isBurstRunning
                    ? 'Firing 5 Parallel Requests...'
                    : 'Bypass UI & Fire 5x Concurrent API Requests'}
                </button>
              </div>

              {burstResults && (
                <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <div className="border-b border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-bold text-slate-700">
                    5x Parallel Request Burst Results (Promise.all)
                  </div>
                  <div className="divide-y divide-slate-100">
                    {burstResults.map((item) => (
                      <div
                        key={item.requestIndex}
                        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-slate-500">
                            Req #{item.requestIndex}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                            {item.mode === 'SAME_IDEMPOTENCY_KEY'
                              ? 'Same Idempotency-Key'
                              : 'Rotated Key + Same Session'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                              item.httpStatus === 201
                                ? 'bg-emerald-50 text-emerald-700'
                                : item.httpStatus === 200
                                  ? 'bg-blue-50 text-blue-700'
                                  : 'bg-amber-50 text-amber-800'
                            }`}
                          >
                            HTTP {item.httpStatus} · {item.outcome}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">
                            {item.elapsedMs}ms
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Right Column: Tokens, Confirmed Receipt, Audit Feed, Orders DB */}
          <div className="space-y-6 lg:col-span-5">
            {/* Active Checkout Tokens */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-blue-600" />
                  <h2 className="text-sm font-bold text-slate-900">Active Checkout Protection</h2>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                    tokens.completedOrder
                      ? 'bg-emerald-50 text-emerald-700'
                      : isSubmitting
                        ? 'bg-amber-50 text-amber-700'
                        : 'bg-blue-50 text-blue-700'
                  }`}
                >
                  {tokens.completedOrder
                    ? 'ORDER LOCKED'
                    : isSubmitting
                      ? 'IN FLIGHT'
                      : 'READY'}
                </span>
              </div>

              <div className="space-y-2 rounded-xl bg-slate-50 p-3 text-xs">
                <div>
                  <div className="text-[11px] font-semibold text-slate-500">Idempotency-Key</div>
                  <div className="mt-0.5 truncate font-mono text-slate-800">
                    {tokens.idempotencyKey}
                  </div>
                </div>
                <div className="border-t border-slate-200/80 pt-2">
                  <div className="text-[11px] font-semibold text-slate-500">
                    Checkout-Session-ID
                  </div>
                  <div className="mt-0.5 truncate font-mono text-slate-800">
                    {tokens.checkoutSessionId}
                  </div>
                </div>
              </div>
            </section>

            {/* Confirmed Order Receipt */}
            {tokens.completedOrder && (
              <section className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-5 shadow-xs">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-emerald-800">
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                    <h2 className="text-sm font-bold">Confirmed Order Receipt</h2>
                  </div>
                  <span className="rounded-md bg-emerald-600 px-2 py-0.5 font-mono text-xs font-bold text-white">
                    {tokens.completedOrder.id}
                  </span>
                </div>

                <div className="mt-3 space-y-1.5 rounded-xl bg-white p-3.5 text-xs ring-1 ring-emerald-200/70">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Item</span>
                    <span className="font-semibold text-slate-900">
                      {tokens.completedOrder.quantity}x {tokens.completedOrder.productName} (
                      {tokens.completedOrder.shoeSize})
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Customer</span>
                    <span className="font-medium text-slate-800">
                      {tokens.completedOrder.customerName}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Total Charged</span>
                    <span className="font-bold text-slate-900">
                      {formatBdt(tokens.completedOrder.totalBdt)}
                    </span>
                  </div>
                </div>
              </section>
            )}

            {/* Backend Audit Log */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-slate-700" />
                  <h2 className="text-sm font-bold text-slate-900">Backend Protection Audit Feed</h2>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {auditLogs.length} events
                </span>
              </div>

              {auditLogs.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                  Place an order or run the 5x parallel stress test to inspect live server decisions.
                </div>
              ) : (
                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-xl border border-slate-100 bg-slate-50/70 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${outcomeBadgeClass(
                            log.outcome
                          )}`}
                        >
                          {log.httpStatus} · {log.outcome}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          {log.latencyMs}ms
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-700">{log.message}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Persisted Orders Table */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Database className="h-4 w-4 text-slate-700" />
                  <h2 className="text-sm font-bold text-slate-900">Persisted SQLite Orders</h2>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                  {orders.length} total
                </span>
              </div>

              {orders.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-500">
                  No orders persisted yet.
                </div>
              ) : (
                <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                  {orders.map((ord) => (
                    <div
                      key={ord.id}
                      className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs"
                    >
                      <div>
                        <div className="font-mono font-bold text-slate-900">{ord.id}</div>
                        <div className="text-[11px] text-slate-600">
                          {ord.quantity}x {ord.productName} · {ord.shoeSize}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-bold text-slate-900">{formatBdt(ord.totalBdt)}</div>
                        <div className="text-[10px] font-semibold text-emerald-700">CONFIRMED</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
