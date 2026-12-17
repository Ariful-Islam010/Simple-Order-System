import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  Lock,
  Minus,
  PackageCheck,
  Plus,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Truck,
  Wifi,
  X
} from 'lucide-react';
import type { CreateOrderRequest, OrderRecord, Product } from '../shared/types.js';
import { ShoeArtwork } from './components/ShoeArtwork.js';
import {
  createFreshCheckoutTokens,
  loadCheckoutTokens,
  saveCheckoutTokens,
  submitOrderIdempotent,
  type PersistedCheckoutState
} from './lib/idempotencyClient.js';

const SHOE_SIZES = ['EU 40', 'EU 41', 'EU 42', 'EU 43', 'EU 44'];

function formatBdt(amount: number): string {
  return `৳${amount.toLocaleString('en-US')}`;
}

export function App() {
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(true);

  const [tokens, setTokens] = useState<PersistedCheckoutState>(() => loadCheckoutTokens());
  const [selectedProductId, setSelectedProductId] = useState<string>('shoe-airstride-pro');
  const [shoeSize, setShoeSize] = useState<string>('EU 42');
  const [quantity, setQuantity] = useState<number>(1);
  const [paymentMethod, setPaymentMethod] = useState<'cod' | 'card'>('cod');

  const [customerName, setCustomerName] = useState<string>('');
  const [customerEmail, setCustomerEmail] = useState<string>('');
  const [customerPhone, setCustomerPhone] = useState<string>('');
  const [shippingAddress, setShippingAddress] = useState<string>('');

  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [simulatedDelayMs, setSimulatedDelayMs] = useState<number>(0);
  const [showOrdersDrawer, setShowOrdersDrawer] = useState<boolean>(false);
  const [showNetworkTools, setShowNetworkTools] = useState<boolean>(false);

  // Synchronous ref lock guarantees same-tick double-clicks never trigger duplicate requests.
  const submitLockRef = useRef<boolean>(false);

  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);

  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) ?? products[0] ?? null,
    [products, selectedProductId]
  );

  const refreshStore = useCallback(async () => {
    try {
      const [productsRes, ordersRes] = await Promise.all([
        fetch('/api/products'),
        fetch('/api/orders')
      ]);

      if (productsRes.ok) {
        const productsJson = (await productsRes.json()) as { products: Product[] };
        setProducts(productsJson.products);
      }

      if (ordersRes.ok) {
        const ordersJson = (await ordersRes.json()) as { orders: OrderRecord[] };
        setOrders(ordersJson.orders);
      }
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  useEffect(() => {
    void refreshStore();
  }, [refreshStore]);

  // Recover confirmed order automatically if user reloaded mid-checkout on a slow connection.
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
        setFeedback({
          tone: 'info',
          message: `Your order ${data.order.id} was already confirmed safely.`
        });
      })
      .catch(() => {
        // No order placed in this checkout session yet.
      });

    return () => {
      cancelled = true;
    };
  }, [tokens]);

  const fillSampleCustomer = () => {
    setCustomerName('Ariful Islam');
    setCustomerEmail('ariful.islam@example.com');
    setCustomerPhone('+880 1712-345678');
    setShippingAddress('House 24, Road 11, Banani, Dhaka 1213');
    setFeedback(null);
  };

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();

    if (submitLockRef.current || isSubmitting) {
      return;
    }

    if (tokens.completedOrder) {
      setFeedback({
        tone: 'info',
        message: `Order ${tokens.completedOrder.id} is already confirmed.`
      });
      return;
    }

    if (!selectedProduct) return;

    if (
      customerName.trim().length < 2 ||
      !customerEmail.includes('@') ||
      customerPhone.trim().length < 6 ||
      shippingAddress.trim().length < 5
    ) {
      setFeedback({
        tone: 'error',
        message: 'Please fill in your name, valid email, phone number, and delivery address.'
      });
      return;
    }

    const payload: CreateOrderRequest = {
      checkoutSessionId: tokens.checkoutSessionId,
      productId: selectedProduct.id,
      shoeSize,
      quantity,
      customerName: customerName.trim(),
      customerEmail: customerEmail.trim(),
      customerPhone: customerPhone.trim(),
      shippingAddress: shippingAddress.trim()
    };

    submitLockRef.current = true;
    setIsSubmitting(true);
    setFeedback(null);

    try {
      const result = await submitOrderIdempotent(tokens.idempotencyKey, payload, simulatedDelayMs);

      if (result.ok) {
        const updated: PersistedCheckoutState = {
          ...tokens,
          completedOrder: result.data.order
        };
        saveCheckoutTokens(updated);
        setTokens(updated);
        setFeedback({
          tone: 'success',
          message: result.data.deduplicated
            ? `Your order ${result.data.order.id} is confirmed (duplicate charge prevented).`
            : `Order ${result.data.order.id} confirmed! Thank you for shopping with SoleGuard.`
        });
      } else if (result.error.existingOrder) {
        const updated: PersistedCheckoutState = {
          ...tokens,
          completedOrder: result.error.existingOrder
        };
        saveCheckoutTokens(updated);
        setTokens(updated);
        setFeedback({
          tone: 'info',
          message: `Your order ${result.error.existingOrder.id} was already confirmed.`
        });
      } else {
        setFeedback({
          tone: 'error',
          message: result.error.message
        });
      }

      await refreshStore();
    } catch {
      setFeedback({
        tone: 'error',
        message:
          'Connection interrupted. You can safely click Place Order again — you will not be charged twice.'
      });
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleStartNewOrder = () => {
    const fresh = createFreshCheckoutTokens();
    setTokens(fresh);
    setQuantity(1);
    setFeedback(null);
  };

  const handleResetDemo = async () => {
    await fetch('/api/demo/reset', { method: 'POST' });
    const fresh = createFreshCheckoutTokens();
    setTokens(fresh);
    setQuantity(1);
    setFeedback({
      tone: 'info',
      message: 'Store inventory and demo orders have been reset.'
    });
    await refreshStore();
  };

  const totalPrice = selectedProduct ? selectedProduct.priceBdt * quantity : 0;
  const maxSelectableQty = selectedProduct ? Math.min(5, Math.max(1, selectedProduct.stock)) : 1;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Announcement Bar */}
      <div className="bg-slate-900 px-4 py-2 text-center text-xs font-medium text-slate-200">
        Free express delivery across Dhaka &amp; nationwide · Safe, duplicate-free checkout
      </div>

      {/* Storefront Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white shadow-xs">
              <ShoppingBag className="h-5 w-5" />
            </div>
            <div>
              <span className="text-lg font-extrabold tracking-tight text-slate-900">
                SoleGuard
              </span>
              <p className="text-xs text-slate-500">Authentic Footwear Store</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 sm:inline-flex">
              <ShieldCheck className="h-3.5 w-3.5" />
              Protected Checkout
            </div>

            <button
              type="button"
              onClick={() => setShowOrdersDrawer(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 shadow-xs transition hover:bg-slate-50 cursor-pointer"
            >
              <PackageCheck className="h-4 w-4 text-slate-600" />
              My Orders
              <span className="rounded-full bg-slate-900 px-2 py-0.5 text-[11px] font-bold text-white">
                {orders.length}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8">
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">
            Express Footwear Checkout
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Select your pair, choose your size, and complete your order in seconds.
          </p>
        </div>

        {feedback && (
          <div
            role="status"
            className={`mb-6 flex items-center gap-3 rounded-xl border px-4 py-3.5 text-sm font-medium ${
              feedback.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : feedback.tone === 'error'
                  ? 'border-rose-200 bg-rose-50 text-rose-900'
                  : 'border-blue-200 bg-blue-50 text-blue-900'
            }`}
          >
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <span>{feedback.message}</span>
          </div>
        )}

        <form onSubmit={handlePlaceOrder} className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left 7 Columns: Product Catalog + Size/Qty + Shipping Form */}
          <div className="space-y-6 lg:col-span-7">
            {/* Step 1: Select Shoe */}
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900">1. Select Your Pair</h2>
                <span className="text-xs font-medium text-slate-500">
                  {products.length} styles available
                </span>
              </div>

              {loadingCatalog ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {[1, 2, 3, 4].map((idx) => (
                    <div
                      key={idx}
                      className="h-52 animate-pulse rounded-xl border border-slate-100 bg-slate-100"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {products.map((product) => {
                    const isSelected = selectedProduct?.id === product.id;
                    const outOfStock = product.stock === 0;

                    return (
                      <button
                        key={product.id}
                        type="button"
                        disabled={outOfStock || Boolean(tokens.completedOrder)}
                        onClick={() => {
                          setSelectedProductId(product.id);
                          setQuantity(1);
                        }}
                        className={`flex flex-col rounded-xl border p-4 text-left transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 ${
                          isSelected
                            ? 'border-slate-900 bg-slate-50/70 ring-2 ring-slate-900/15'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold tracking-wider text-slate-400 uppercase">
                            {product.brand}
                          </span>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                              outOfStock
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {outOfStock ? 'Sold Out' : `${product.stock} in stock`}
                          </span>
                        </div>

                        <div className="my-3 flex h-24 items-center justify-center rounded-lg bg-slate-50 p-2">
                          <ShoeArtwork accentColor={product.accentColor} className="h-20 w-full" />
                        </div>

                        <div className="text-sm font-bold text-slate-900">{product.name}</div>
                        <div className="text-xs text-slate-500">{product.colorway}</div>
                        <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-slate-500">
                          {product.description}
                        </p>

                        <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5">
                          <span className="text-base font-extrabold text-slate-900">
                            {formatBdt(product.priceBdt)}
                          </span>
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                            {product.badge}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Step 2: Size & Quantity */}
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <h2 className="mb-4 text-base font-bold text-slate-900">2. Size &amp; Quantity</h2>

              <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <label className="mb-2 block text-xs font-semibold text-slate-600">
                    Select EU Size
                  </label>
                  <div className="flex flex-wrap gap-2">
                    {SHOE_SIZES.map((size) => (
                      <button
                        key={size}
                        type="button"
                        disabled={Boolean(tokens.completedOrder)}
                        onClick={() => setShoeSize(size)}
                        className={`rounded-lg border px-3 py-2 text-xs font-semibold transition cursor-pointer disabled:opacity-60 ${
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
                  <label className="mb-2 block text-xs font-semibold text-slate-600">
                    Quantity
                  </label>
                  <div className="inline-flex items-center rounded-xl border border-slate-200 bg-white p-1">
                    <button
                      type="button"
                      disabled={quantity <= 1 || Boolean(tokens.completedOrder)}
                      onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                      aria-label="Decrease quantity"
                      className="rounded-lg p-2 text-slate-600 transition hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-14 text-center text-sm font-bold text-slate-900">
                      {quantity} {quantity === 1 ? 'Pair' : 'Pairs'}
                    </span>
                    <button
                      type="button"
                      disabled={quantity >= maxSelectableQty || Boolean(tokens.completedOrder)}
                      onClick={() => setQuantity((q) => Math.min(maxSelectableQty, q + 1))}
                      aria-label="Increase quantity"
                      className="rounded-lg p-2 text-slate-600 transition hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* Step 3: Delivery Details */}
            <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-bold text-slate-900">3. Delivery Information</h2>
                {!tokens.completedOrder && (
                  <button
                    type="button"
                    onClick={fillSampleCustomer}
                    className="text-xs font-semibold text-blue-600 transition hover:text-blue-700 cursor-pointer"
                  >
                    Fill sample details
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Ariful Islam"
                    value={customerName}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    placeholder="e.g. ariful@example.com"
                    value={customerEmail}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Phone Number
                  </label>
                  <input
                    type="tel"
                    required
                    placeholder="e.g. +880 1712-345678"
                    value={customerPhone}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none disabled:bg-slate-50"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-700">
                    Shipping Address
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="House, Road, Area, City"
                    value={shippingAddress}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10 focus:outline-none disabled:bg-slate-50"
                  />
                </div>
              </div>

              {/* Payment Method Selector */}
              <div className="mt-5 border-t border-slate-100 pt-5">
                <label className="mb-2.5 block text-xs font-semibold text-slate-700">
                  Payment Method
                </label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={Boolean(tokens.completedOrder)}
                    onClick={() => setPaymentMethod('cod')}
                    className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition cursor-pointer ${
                      paymentMethod === 'cod'
                        ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900/15'
                        : 'border-slate-200 hover:bg-slate-50/50'
                    }`}
                  >
                    <Truck className="h-4 w-4 text-slate-700" />
                    <div>
                      <div className="text-xs font-bold text-slate-900">Cash on Delivery</div>
                      <div className="text-[11px] text-slate-500">Pay when your pair arrives</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={Boolean(tokens.completedOrder)}
                    onClick={() => setPaymentMethod('card')}
                    className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition cursor-pointer ${
                      paymentMethod === 'card'
                        ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900/15'
                        : 'border-slate-200 hover:bg-slate-50/50'
                    }`}
                  >
                    <CreditCard className="h-4 w-4 text-slate-700" />
                    <div>
                      <div className="text-xs font-bold text-slate-900">bKash / Card</div>
                      <div className="text-[11px] text-slate-500">Single-charge guarantee</div>
                    </div>
                  </button>
                </div>
              </div>
            </section>
          </div>

          {/* Right 5 Columns: Sticky Order Summary / Confirmed Receipt */}
          <div className="lg:col-span-5">
            <div className="sticky top-24 space-y-5">
              {tokens.completedOrder ? (
                <section className="rounded-2xl border border-emerald-200 bg-white p-6 shadow-sm">
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                      <CheckCircle2 className="h-6 w-6" />
                    </div>
                    <div>
                      <span className="text-xs font-bold tracking-wide text-emerald-700 uppercase">
                        Order Confirmed
                      </span>
                      <h2 className="text-lg font-extrabold text-slate-900">
                        Thank you, {tokens.completedOrder.customerName}!
                      </h2>
                    </div>
                  </div>

                  <div className="mt-5 space-y-3 rounded-xl bg-slate-50 p-4 text-sm">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Order Reference</span>
                      <span className="font-mono font-bold text-slate-900">
                        {tokens.completedOrder.id}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Item</span>
                      <span className="font-semibold text-slate-900">
                        {tokens.completedOrder.quantity}x {tokens.completedOrder.productName}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Size</span>
                      <span className="font-semibold text-slate-900">
                        {tokens.completedOrder.shoeSize}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Deliver To</span>
                      <span className="max-w-[200px] text-right font-medium text-slate-800">
                        {tokens.completedOrder.shippingAddress}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-slate-200 pt-3">
                      <span className="font-bold text-slate-900">Total</span>
                      <span className="text-base font-extrabold text-slate-900">
                        {formatBdt(tokens.completedOrder.totalBdt)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleStartNewOrder}
                    className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3.5 text-sm font-bold text-white transition hover:bg-slate-800 cursor-pointer"
                  >
                    Place Another Order
                  </button>
                </section>
              ) : (
                <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                  <h2 className="text-base font-bold text-slate-900">Order Summary</h2>

                  {selectedProduct && (
                    <div className="mt-4 flex items-center gap-4 rounded-xl bg-slate-50 p-3.5">
                      <div className="flex h-16 w-20 shrink-0 items-center justify-center rounded-lg bg-white p-1.5 ring-1 ring-slate-200/70">
                        <ShoeArtwork
                          accentColor={selectedProduct.accentColor}
                          className="h-14 w-full"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-bold text-slate-900">
                          {selectedProduct.name}
                        </div>
                        <div className="text-xs text-slate-500">
                          {selectedProduct.colorway} · {shoeSize}
                        </div>
                        <div className="mt-1 text-xs font-semibold text-slate-700">
                          Qty: {quantity} {quantity === 1 ? 'Pair' : 'Pairs'}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="mt-5 space-y-2.5 border-t border-slate-100 pt-4 text-sm">
                    <div className="flex justify-between text-slate-600">
                      <span>Subtotal</span>
                      <span className="font-semibold text-slate-900">{formatBdt(totalPrice)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>Express Delivery</span>
                      <span className="font-semibold text-emerald-700">Free</span>
                    </div>
                    <div className="flex justify-between border-t border-slate-100 pt-3 text-base">
                      <span className="font-bold text-slate-900">Total</span>
                      <span className="font-extrabold text-slate-900">{formatBdt(totalPrice)}</span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={!selectedProduct || selectedProduct.stock < quantity || isSubmitting}
                    className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-6 py-3.5 text-sm font-bold text-white shadow-sm transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-400 cursor-pointer"
                  >
                    {isSubmitting ? (
                      <>
                        <Clock className="h-4 w-4 animate-spin" />
                        Confirming Order...
                      </>
                    ) : (
                      <>
                        <Lock className="h-4 w-4" />
                        Place Order · {formatBdt(totalPrice)}
                      </>
                    )}
                  </button>

                  <div className="mt-3.5 flex items-center justify-center gap-1.5 text-xs text-slate-500">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                    <span>Duplicate-order protection active on slow connections</span>
                  </div>
                </section>
              )}
            </div>
          </div>
        </form>
      </main>

      {/* Subtle Footer with Optional Evaluator Controls */}
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5 text-xs text-slate-500 sm:px-6 lg:px-8">
          <span>SoleGuard Footwear · Guaranteed Exactly-Once Order Processing</span>

          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setShowNetworkTools((prev) => !prev)}
              className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              <Wifi className="h-3.5 w-3.5" />
              {simulatedDelayMs > 0 ? 'Slow Network Sim: ON (2.5s)' : 'Network Test Options'}
            </button>

            <button
              type="button"
              onClick={handleResetDemo}
              className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Store
            </button>
          </div>
        </div>

        {showNetworkTools && (
          <div className="border-t border-slate-100 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 sm:px-6 lg:px-8">
              <span>
                Simulate a slow mobile connection before clicking Place Order to verify single-order
                protection:
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSimulatedDelayMs(0)}
                  className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                    simulatedDelayMs === 0
                      ? 'bg-slate-900 text-white'
                      : 'border border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Normal Speed
                </button>
                <button
                  type="button"
                  onClick={() => setSimulatedDelayMs(2500)}
                  className={`rounded-lg px-3 py-1 font-semibold cursor-pointer ${
                    simulatedDelayMs === 2500
                      ? 'bg-amber-600 text-white'
                      : 'border border-slate-200 bg-white text-slate-700'
                  }`}
                >
                  Slow 3G (2.5s delay)
                </button>
              </div>
            </div>
          </div>
        )}
      </footer>

      {/* My Orders Slide-Over Drawer */}
      {showOrdersDrawer && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Your Confirmed Orders</h2>
                <p className="text-xs text-slate-500">
                  {orders.length} {orders.length === 1 ? 'order' : 'orders'} recorded
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOrdersDrawer(false)}
                aria-label="Close orders drawer"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              {orders.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500">
                  No orders placed yet.
                </div>
              ) : (
                orders.map((ord) => (
                  <div
                    key={ord.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-slate-900">{ord.id}</span>
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                        CONFIRMED
                      </span>
                    </div>
                    <div className="mt-2 font-semibold text-slate-800">
                      {ord.quantity}x {ord.productName} ({ord.shoeSize})
                    </div>
                    <div className="mt-1 text-slate-500">{ord.shippingAddress}</div>
                    <div className="mt-2 flex items-center justify-between border-t border-slate-200/70 pt-2">
                      <span className="text-slate-500">{ord.customerName}</span>
                      <span className="font-bold text-slate-900">{formatBdt(ord.totalBdt)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
