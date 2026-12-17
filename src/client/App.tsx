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

function toSentenceBrand(raw: string): string {
  return raw
    .toLowerCase()
    .split(' ')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : ''))
    .join(' ');
}

const CONTROL_TRANSITION =
  'transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]';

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
          message: `Order ${data.order.id} was already confirmed`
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
    setCustomerPhone('+880 1712 345678');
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
        message: `Order ${tokens.completedOrder.id} is already confirmed`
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
        message: 'Enter your full name, email, phone number, and delivery address.'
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
            ? `Order ${result.data.order.id} confirmed without duplicate charge`
            : `Order ${result.data.order.id} confirmed for ${result.data.order.quantity} ${
                result.data.order.quantity === 1 ? 'pair' : 'pairs'
              }`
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
          message: `Order ${result.error.existingOrder.id} is already confirmed`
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
        message: 'Connection interrupted. Retry safely without creating a duplicate order.'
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
      message: 'Store inventory and orders reset'
    });
    await refreshStore();
  };

  const totalPrice = selectedProduct ? selectedProduct.priceBdt * quantity : 0;
  const maxSelectableQty = selectedProduct ? Math.min(5, Math.max(1, selectedProduct.stock)) : 1;

  return (
    <div className="min-h-screen flex flex-col bg-[#f7f4ee] text-[#1f1b16]">
      {/* Top Delivery Notice */}
      <div className="border-b border-[#1f1b16]/[0.08] bg-[#efe9df] px-4 py-2 text-center text-xs font-normal text-[#5e554a]">
        Complimentary delivery across Bangladesh · Single-order checkout guarantee
      </div>

      {/* Storefront Header */}
      <header className="sticky top-0 z-30 border-b border-[#1f1b16]/[0.08] bg-[#fdfbf7]/95 backdrop-blur-xs">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-[8px] bg-[#1f1b16] text-[#fdfbf7]">
              <ShoppingBag size={18} strokeWidth={1.5} />
            </div>
            <div>
              <span className="text-[17px] leading-none font-medium tracking-tight text-[#1f1b16]">
                SoleGuard
              </span>
              <p className="mt-0.5 text-xs text-[#7b7266]">Footwear Studio</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowOrdersDrawer(true)}
            className={`inline-flex h-9 items-center gap-2 rounded-[8px] border border-[#1f1b16]/[0.12] bg-[#fdfbf7] px-3.5 text-xs font-medium text-[#1f1b16] hover:bg-[#efe9df] active:scale-[0.98] cursor-pointer ${CONTROL_TRANSITION}`}
          >
            <PackageCheck size={16} strokeWidth={1.5} className="text-[#5e554a]" />
            <span>Orders</span>
            <span className="font-mono text-xs tabular-nums text-[#7b7266]">{orders.length}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-8">
          <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-[#1f1b16] sm:text-[32px]">
            Footwear checkout
          </h1>
          <p className="mt-2 max-w-xl text-sm leading-5 text-[#5e554a]">
            Select your pair, EU size, and delivery address. Duplicate orders are blocked even on
            slow connections.
          </p>
        </div>

        {feedback && (
          <div
            role="status"
            className={`mb-6 flex items-center gap-2.5 rounded-[10px] border px-4 py-3 text-sm font-normal ${
              feedback.tone === 'success'
                ? 'border-[#16a34a]/25 bg-[#f0fdf4] text-[#166534]'
                : feedback.tone === 'error'
                  ? 'border-[#dc2626]/25 bg-[#fef2f2] text-[#991b1b]'
                  : 'border-[#1f1b16]/[0.12] bg-[#fdfbf7] text-[#1f1b16]'
            }`}
          >
            <CheckCircle2
              size={16}
              strokeWidth={1.5}
              className={
                feedback.tone === 'success'
                  ? 'shrink-0 text-[#16a34a]'
                  : feedback.tone === 'error'
                    ? 'shrink-0 text-[#dc2626]'
                    : 'shrink-0 text-[#5e554a]'
              }
            />
            <span>{feedback.message}</span>
          </div>
        )}

        <form onSubmit={handlePlaceOrder} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left 7 Columns: Catalog + Size/Qty + Delivery Form */}
          <div className="space-y-6 lg:col-span-7">
            {/* Section 1: Select Shoe */}
            <section className="rounded-[16px] border border-[#1f1b16]/[0.08] bg-[#fdfbf7] p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] sm:p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-medium text-[#1f1b16]">1. Select your pair</h2>
                <span className="font-mono text-xs tabular-nums text-[#7b7266]">
                  {products.length} styles
                </span>
              </div>

              {loadingCatalog ? (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {[1, 2, 3, 4].map((idx) => (
                    <div
                      key={idx}
                      className="h-56 animate-pulse rounded-[12px] border border-[#1f1b16]/[0.06] bg-[#efe9df]/60"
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
                        className={`flex flex-col rounded-[12px] border p-4 text-left cursor-pointer disabled:cursor-not-allowed disabled:opacity-55 ${CONTROL_TRANSITION} ${
                          isSelected
                            ? 'border-[#1f1b16] bg-[#efe9df]/55 ring-1 ring-[#1f1b16]'
                            : 'border-[#1f1b16]/[0.08] bg-[#fdfbf7] hover:border-[#1f1b16]/25'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-[#7b7266]">
                            {toSentenceBrand(product.brand)}
                          </span>
                          <span
                            className={`font-mono text-xs tabular-nums ${
                              outOfStock ? 'text-[#dc2626]' : 'text-[#5e554a]'
                            }`}
                          >
                            {outOfStock ? 'Sold out' : `${product.stock} left`}
                          </span>
                        </div>

                        <div className="my-3 flex h-24 items-center justify-center rounded-[8px] bg-[#efe9df]/70 p-2">
                          <ShoeArtwork accentColor={product.accentColor} className="h-20 w-full" />
                        </div>

                        <div className="text-[15px] font-medium text-[#1f1b16]">{product.name}</div>
                        <div className="mt-0.5 text-xs text-[#7b7266]">{product.colorway}</div>
                        <p className="mt-2 line-clamp-2 text-xs leading-[1.45] text-[#5e554a]">
                          {product.description}
                        </p>

                        <div className="mt-3 flex items-center justify-between border-t border-[#1f1b16]/[0.06] pt-3">
                          <span className="font-mono text-sm font-medium tabular-nums text-[#1f1b16]">
                            {formatBdt(product.priceBdt)}
                          </span>
                          <span className="rounded-[6px] bg-[#efe9df] px-2 py-0.5 text-xs text-[#5e554a]">
                            {product.badge}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Section 2: Size & Quantity */}
            <section className="rounded-[16px] border border-[#1f1b16]/[0.08] bg-[#fdfbf7] p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] sm:p-6">
              <h2 className="mb-4 text-base font-medium text-[#1f1b16]">2. Size and quantity</h2>

              <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <label className="mb-2 block text-xs text-[#5e554a]">EU size</label>
                  <div className="flex flex-wrap gap-2">
                    {SHOE_SIZES.map((size) => (
                      <button
                        key={size}
                        type="button"
                        disabled={Boolean(tokens.completedOrder)}
                        onClick={() => setShoeSize(size)}
                        className={`rounded-[8px] border px-3 py-2 text-xs font-medium cursor-pointer disabled:opacity-55 ${CONTROL_TRANSITION} ${
                          shoeSize === size
                            ? 'border-[#1f1b16] bg-[#1f1b16] text-[#fdfbf7]'
                            : 'border-[#1f1b16]/[0.1] bg-[#fdfbf7] text-[#1f1b16] hover:bg-[#efe9df]'
                        }`}
                      >
                        {size}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="mb-2 block text-xs text-[#5e554a]">Quantity</label>
                  <div className="inline-flex items-center rounded-[8px] border border-[#1f1b16]/[0.1] bg-[#fdfbf7] p-1">
                    <button
                      type="button"
                      disabled={quantity <= 1 || Boolean(tokens.completedOrder)}
                      onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                      aria-label="Decrease quantity"
                      className={`rounded-[6px] p-1.5 text-[#5e554a] hover:bg-[#efe9df] disabled:opacity-35 cursor-pointer ${CONTROL_TRANSITION}`}
                    >
                      <Minus size={16} strokeWidth={1.5} />
                    </button>
                    <span className="min-w-16 text-center font-mono text-xs font-medium tabular-nums text-[#1f1b16]">
                      {quantity} {quantity === 1 ? 'pair' : 'pairs'}
                    </span>
                    <button
                      type="button"
                      disabled={quantity >= maxSelectableQty || Boolean(tokens.completedOrder)}
                      onClick={() => setQuantity((q) => Math.min(maxSelectableQty, q + 1))}
                      aria-label="Increase quantity"
                      className={`rounded-[6px] p-1.5 text-[#5e554a] hover:bg-[#efe9df] disabled:opacity-35 cursor-pointer ${CONTROL_TRANSITION}`}
                    >
                      <Plus size={16} strokeWidth={1.5} />
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* Section 3: Delivery Details */}
            <section className="rounded-[16px] border border-[#1f1b16]/[0.08] bg-[#fdfbf7] p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)] sm:p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-medium text-[#1f1b16]">3. Delivery details</h2>
                {!tokens.completedOrder && (
                  <button
                    type="button"
                    onClick={fillSampleCustomer}
                    className={`text-xs font-medium text-[#5e554a] underline decoration-[#1f1b16]/25 underline-offset-4 hover:text-[#1f1b16] cursor-pointer ${CONTROL_TRANSITION}`}
                  >
                    Fill sample details
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs text-[#5e554a]">Full name</label>
                  <input
                    type="text"
                    required
                    placeholder="Ariful Islam"
                    value={customerName}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className={`w-full rounded-[8px] border border-[#1f1b16]/[0.12] bg-[#fdfbf7] px-3 py-2.5 text-sm text-[#1f1b16] placeholder:text-[#7b7266]/70 focus:border-[#1f1b16] focus:outline-none disabled:bg-[#efe9df]/60 ${CONTROL_TRANSITION}`}
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs text-[#5e554a]">Email address</label>
                  <input
                    type="email"
                    required
                    placeholder="ariful@example.com"
                    value={customerEmail}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    className={`w-full rounded-[8px] border border-[#1f1b16]/[0.12] bg-[#fdfbf7] px-3 py-2.5 text-sm text-[#1f1b16] placeholder:text-[#7b7266]/70 focus:border-[#1f1b16] focus:outline-none disabled:bg-[#efe9df]/60 ${CONTROL_TRANSITION}`}
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs text-[#5e554a]">Phone number</label>
                  <input
                    type="tel"
                    required
                    placeholder="+880 1712 345678"
                    value={customerPhone}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className={`w-full rounded-[8px] border border-[#1f1b16]/[0.12] bg-[#fdfbf7] px-3 py-2.5 text-sm text-[#1f1b16] placeholder:text-[#7b7266]/70 focus:border-[#1f1b16] focus:outline-none disabled:bg-[#efe9df]/60 ${CONTROL_TRANSITION}`}
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs text-[#5e554a]">Delivery address</label>
                  <input
                    type="text"
                    required
                    placeholder="House 24, Road 11, Banani, Dhaka"
                    value={shippingAddress}
                    disabled={Boolean(tokens.completedOrder)}
                    onChange={(e) => setShippingAddress(e.target.value)}
                    className={`w-full rounded-[8px] border border-[#1f1b16]/[0.12] bg-[#fdfbf7] px-3 py-2.5 text-sm text-[#1f1b16] placeholder:text-[#7b7266]/70 focus:border-[#1f1b16] focus:outline-none disabled:bg-[#efe9df]/60 ${CONTROL_TRANSITION}`}
                  />
                </div>
              </div>

              <div className="mt-5 border-t border-[#1f1b16]/[0.06] pt-5">
                <label className="mb-2.5 block text-xs text-[#5e554a]">Payment method</label>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={Boolean(tokens.completedOrder)}
                    onClick={() => setPaymentMethod('cod')}
                    className={`flex items-center gap-3 rounded-[10px] border p-3.5 text-left cursor-pointer ${CONTROL_TRANSITION} ${
                      paymentMethod === 'cod'
                        ? 'border-[#1f1b16] bg-[#efe9df]/65 ring-1 ring-[#1f1b16]'
                        : 'border-[#1f1b16]/[0.08] bg-[#fdfbf7] hover:bg-[#efe9df]/40'
                    }`}
                  >
                    <Truck size={16} strokeWidth={1.5} className="shrink-0 text-[#5e554a]" />
                    <div>
                      <div className="text-xs font-medium text-[#1f1b16]">Cash on delivery</div>
                      <div className="text-xs text-[#7b7266]">Pay on arrival</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={Boolean(tokens.completedOrder)}
                    onClick={() => setPaymentMethod('card')}
                    className={`flex items-center gap-3 rounded-[10px] border p-3.5 text-left cursor-pointer ${CONTROL_TRANSITION} ${
                      paymentMethod === 'card'
                        ? 'border-[#1f1b16] bg-[#efe9df]/65 ring-1 ring-[#1f1b16]'
                        : 'border-[#1f1b16]/[0.08] bg-[#fdfbf7] hover:bg-[#efe9df]/40'
                    }`}
                  >
                    <CreditCard size={16} strokeWidth={1.5} className="shrink-0 text-[#5e554a]" />
                    <div>
                      <div className="text-xs font-medium text-[#1f1b16]">bKash or card</div>
                      <div className="text-xs text-[#7b7266]">Single-charge lock</div>
                    </div>
                  </button>
                </div>
              </div>
            </section>
          </div>

          {/* Right 5 Columns: Sticky Order Summary / Confirmed Receipt */}
          <div className="lg:col-span-5">
            <div className="sticky top-24">
              {tokens.completedOrder ? (
                <section className="rounded-[16px] border border-[#16a34a]/25 bg-[#fdfbf7] p-6 shadow-[0_8px_24px_rgba(0,0,0,0.05)]">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[#f0fdf4] text-[#16a34a]">
                      <CheckCircle2 size={18} strokeWidth={1.5} />
                    </div>
                    <div>
                      <div className="text-xs font-medium text-[#16a34a]">Order confirmed</div>
                      <h2 className="text-lg font-medium text-[#1f1b16]">
                        Placed for {tokens.completedOrder.customerName}
                      </h2>
                    </div>
                  </div>

                  <div className="mt-5 space-y-3 rounded-[10px] bg-[#efe9df]/60 p-4 text-sm">
                    <div className="flex justify-between gap-2">
                      <span className="text-[#5e554a]">Order reference</span>
                      <span className="font-mono font-medium text-[#1f1b16]">
                        {tokens.completedOrder.id}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#5e554a]">Item</span>
                      <span className="text-right font-medium text-[#1f1b16]">
                        {tokens.completedOrder.quantity}x {tokens.completedOrder.productName}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#5e554a]">Size</span>
                      <span className="font-mono text-xs text-[#1f1b16]">
                        {tokens.completedOrder.shoeSize}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#5e554a]">Deliver to</span>
                      <span className="max-w-[200px] text-right text-[#1f1b16]">
                        {tokens.completedOrder.shippingAddress}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-[#1f1b16]/[0.08] pt-3">
                      <span className="font-medium text-[#1f1b16]">Total</span>
                      <span className="font-mono font-medium tabular-nums text-[#1f1b16]">
                        {formatBdt(tokens.completedOrder.totalBdt)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleStartNewOrder}
                    className={`mt-5 flex h-11 w-full items-center justify-center rounded-[8px] bg-[#1f1b16] px-5 text-sm font-medium text-[#fdfbf7] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] hover:bg-[#332c24] active:scale-[0.98] cursor-pointer ${CONTROL_TRANSITION}`}
                  >
                    Place another order
                  </button>
                </section>
              ) : (
                <section className="rounded-[16px] border border-[#1f1b16]/[0.08] bg-[#fdfbf7] p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
                  <h2 className="text-base font-medium text-[#1f1b16]">Order summary</h2>

                  {selectedProduct && (
                    <div className="mt-4 flex items-center gap-4 rounded-[10px] bg-[#efe9df]/60 p-3.5">
                      <div className="flex h-16 w-20 shrink-0 items-center justify-center rounded-[8px] border border-[#1f1b16]/[0.06] bg-[#fdfbf7] p-1.5">
                        <ShoeArtwork
                          accentColor={selectedProduct.accentColor}
                          className="h-14 w-full"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-[#1f1b16]">
                          {selectedProduct.name}
                        </div>
                        <div className="text-xs text-[#7b7266]">
                          {selectedProduct.colorway} · {shoeSize}
                        </div>
                        <div className="mt-1 font-mono text-xs tabular-nums text-[#5e554a]">
                          Qty {quantity} {quantity === 1 ? 'pair' : 'pairs'}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="mt-5 space-y-2.5 border-t border-[#1f1b16]/[0.08] pt-4 text-sm">
                    <div className="flex justify-between text-[#5e554a]">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums text-[#1f1b16]">
                        {formatBdt(totalPrice)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#5e554a]">
                      <span>Delivery</span>
                      <span className="text-[#16a34a]">Complimentary</span>
                    </div>
                    <div className="flex justify-between border-t border-[#1f1b16]/[0.08] pt-3 text-base">
                      <span className="font-medium text-[#1f1b16]">Total</span>
                      <span className="font-mono font-medium tabular-nums text-[#1f1b16]">
                        {formatBdt(totalPrice)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={!selectedProduct || selectedProduct.stock < quantity || isSubmitting}
                    className={`mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-[8px] bg-[#1f1b16] px-6 text-sm font-medium text-[#fdfbf7] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] hover:bg-[#332c24] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer ${CONTROL_TRANSITION}`}
                  >
                    {isSubmitting ? (
                      <>
                        <Clock size={16} strokeWidth={1.5} className="animate-spin" />
                        <span>Confirming order</span>
                      </>
                    ) : (
                      <>
                        <Lock size={16} strokeWidth={1.5} />
                        <span className="tabular-nums">Place order · {formatBdt(totalPrice)}</span>
                      </>
                    )}
                  </button>

                  <div className="mt-3.5 flex items-center justify-center gap-2 text-xs text-[#7b7266]">
                    <ShieldCheck size={16} strokeWidth={1.5} className="text-[#5e554a]" />
                    <span>Protected against duplicate orders on slow connections</span>
                  </div>
                </section>
              )}
            </div>
          </div>
        </form>
      </main>

      {/* Quiet Footer with Optional Network Test & Reset */}
      <footer className="border-t border-[#1f1b16]/[0.08] bg-[#fdfbf7]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-5 text-xs text-[#7b7266] sm:px-6 lg:px-8">
          <span>SoleGuard Footwear · Single-order guarantee</span>

          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={() => setShowNetworkTools((prev) => !prev)}
              className={`inline-flex items-center gap-2 font-medium text-[#5e554a] hover:text-[#1f1b16] cursor-pointer ${CONTROL_TRANSITION}`}
            >
              <Wifi size={16} strokeWidth={1.5} className="text-[#7b7266]" />
              <span>{simulatedDelayMs > 0 ? 'Slow network: 2.5s' : 'Network test'}</span>
            </button>

            <button
              type="button"
              onClick={handleResetDemo}
              className={`inline-flex items-center gap-2 font-medium text-[#5e554a] hover:text-[#1f1b16] cursor-pointer ${CONTROL_TRANSITION}`}
            >
              <RotateCcw size={16} strokeWidth={1.5} className="text-[#7b7266]" />
              <span>Reset store</span>
            </button>
          </div>
        </div>

        {showNetworkTools && (
          <div className="border-t border-[#1f1b16]/[0.06] bg-[#efe9df]/60 px-4 py-3 text-xs text-[#5e554a]">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 sm:px-6 lg:px-8">
              <span>Simulate slow mobile latency before placing an order</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSimulatedDelayMs(0)}
                  className={`rounded-[6px] px-3 py-1.5 font-medium cursor-pointer ${CONTROL_TRANSITION} ${
                    simulatedDelayMs === 0
                      ? 'bg-[#1f1b16] text-[#fdfbf7]'
                      : 'border border-[#1f1b16]/[0.12] bg-[#fdfbf7] text-[#1f1b16]'
                  }`}
                >
                  Normal speed
                </button>
                <button
                  type="button"
                  onClick={() => setSimulatedDelayMs(2500)}
                  className={`rounded-[6px] px-3 py-1.5 font-medium cursor-pointer ${CONTROL_TRANSITION} ${
                    simulatedDelayMs === 2500
                      ? 'bg-[#b45309] text-[#fdfbf7]'
                      : 'border border-[#1f1b16]/[0.12] bg-[#fdfbf7] text-[#1f1b16]'
                  }`}
                >
                  Slow 3G (2.5s)
                </button>
              </div>
            </div>
          </div>
        )}
      </footer>

      {/* Orders Slide-Over Drawer */}
      {showOrdersDrawer && (
        <div className="fixed inset-0 z-50 flex justify-end bg-[#1f1b16]/35 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-md flex-col border-l border-[#1f1b16]/[0.08] bg-[#fdfbf7] shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
            <div className="flex items-center justify-between border-b border-[#1f1b16]/[0.08] px-5 py-4">
              <div>
                <h2 className="text-base font-medium text-[#1f1b16]">Confirmed orders</h2>
                <p className="font-mono text-xs tabular-nums text-[#7b7266]">
                  {orders.length} {orders.length === 1 ? 'order' : 'orders'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOrdersDrawer(false)}
                aria-label="Close orders drawer"
                className={`rounded-[8px] p-1.5 text-[#5e554a] hover:bg-[#efe9df] cursor-pointer ${CONTROL_TRANSITION}`}
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-5">
              {orders.length === 0 ? (
                <div className="rounded-[12px] border border-dashed border-[#1f1b16]/[0.14] p-8 text-center text-sm text-[#7b7266]">
                  No orders placed yet
                </div>
              ) : (
                orders.map((ord) => (
                  <div
                    key={ord.id}
                    className="rounded-[12px] border border-[#1f1b16]/[0.08] bg-[#efe9df]/45 p-4 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-medium text-[#1f1b16]">{ord.id}</span>
                      <span className="text-xs font-medium text-[#16a34a]">Confirmed</span>
                    </div>
                    <div className="mt-2 font-medium text-[#1f1b16]">
                      {ord.quantity}x {ord.productName} ({ord.shoeSize})
                    </div>
                    <div className="mt-1 text-[#5e554a]">{ord.shippingAddress}</div>
                    <div className="mt-2.5 flex items-center justify-between border-t border-[#1f1b16]/[0.06] pt-2.5">
                      <span className="text-[#5e554a]">{ord.customerName}</span>
                      <span className="font-mono font-medium tabular-nums text-[#1f1b16]">
                        {formatBdt(ord.totalBdt)}
                      </span>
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
