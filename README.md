# SoleGuard — Idempotent Sneaker Order System

A production-grade full-stack order system built to guarantee **exactly-once order creation** even under slow networks, impatient double-taps, page reloads, or concurrent API race conditions.

> *"Slow network or double-tap? You still get exactly one pair of shoes."*

- **Live Deployment (Azure App Service — East Asia):** https://soleguard-orders-25276.azurewebsites.net
- **Health Check:** https://soleguard-orders-25276.azurewebsites.net/api/health

---

## Architecture: 7-Layer Duplicate-Order Defense

Disabling the submit button in React is **not enough**: state updates are asynchronous (same-tick double-clicks slip through), page refreshes reset local UI state, and raw HTTP retries or parallel API requests bypass frontend code completely. SoleGuard enforces protection across **both Frontend and Backend**:

### Frontend Protection (Layers 1–3)
1. **Synchronous `useRef` Lock:** Blocks rapid same-millisecond double-clicks before React commits state re-renders.
2. **In-Flight Single-Flight Registry:** Deduplicates concurrent client calls sharing the same `Idempotency-Key` so only one `fetch()` ever leaves the browser.
3. **Persistent Checkout Tokens (`localStorage` + Recovery):** Generates and persists both `Idempotency-Key` and `Checkout-Session-ID` across page reloads. If the page reloads mid-flight on a slow network, `/api/orders/session/:sessionId` recovers the confirmed receipt automatically.

### Backend Protection (Layers 4–7)
4. **Mandatory `Idempotency-Key` & `checkoutSessionId` Validation:** Rejects missing or malformed keys (`400 Bad Request`) via strict Zod schemas.
5. **Atomic SQLite `BEGIN IMMEDIATE` Lock:** Acquires a write lock upfront before processing so concurrent requests arriving simultaneously cannot pass a check-then-insert TOCTOU race condition (`409 CONCURRENT_REQUEST_IN_FLIGHT`).
6. **SHA-256 Payload Fingerprinting:** Computes a canonical hash of the order payload. Reusing an `Idempotency-Key` with an identical payload replays the original `200 OK` receipt; reusing it with a modified payload is rejected (`409 IDEMPOTENCY_PAYLOAD_MISMATCH`).
7. **Database `UNIQUE` Constraints + Atomic Inventory Guard:** Enforces `UNIQUE(idempotency_key)` and `UNIQUE(checkout_session_id)` at the SQLite schema level alongside `UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?`.

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 6, Tailwind CSS v4, Lucide Icons
- **Backend:** Node.js 22+ LTS (`node:sqlite` WAL mode), Express, Zod, Helmet
- **Testing:** Node built-in test runner (`node --test`) + Supertest (unit, replay, mismatch, stock boundary, and 8x parallel race-condition tests)
- **CI/CD:** GitHub Actions (`.github/workflows/ci-cd.yml`)

---

## Local Development & Verification

```bash
# 1. Install dependencies
npm install

# 2. Run dev server (Express API on :3001 + Vite on :5173)
npm run dev

# 3. Run typecheck, tests, and production build
npm run typecheck
npm test
npm run build
npm start
```

---

## API Endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Service & SQLite connectivity healthcheck |
| `GET` | `/api/products` | List available shoes and live stock counts |
| `POST` | `/api/orders` | Idempotent order creation (`Idempotency-Key` header required) |
| `GET` | `/api/orders` | List confirmed orders and live protection audit log |
| `GET` | `/api/orders/session/:sessionId` | Recover order receipt after network drop / reload |
| `POST` | `/api/demo/reset` | Reset inventory & demo state for evaluation |

---

## Azure Deployment (Azure for Students Friendly)

Closest Azure regions to Bangladesh with lowest latency: **`southeastasia`** (Singapore) or **`centralindia`** (Pune) / **`eastasia`** (Hong Kong).

```bash
# 1. Login to Azure
az login

# 2. Check regions allowed on your Azure for Students subscription
az account list-locations --query "[?metadata.regionCategory=='Recommended'].{Name:name, Display:displayName}" -o table

# 3. Set variables (use unique app name)
RG="rg-simple-order-system"
LOCATION="southeastasia"   # fallback: centralindia or eastasia
PLAN="asp-simple-order-system"
APP="soleguard-orders-$RANDOM"

# 4. Create Resource Group, App Service Plan (B1 or F1), and Node 22 LTS Web App
az group create --name "$RG" --location "$LOCATION"
az appservice plan create --name "$PLAN" --resource-group "$RG" --sku B1 --is-linux
az webapp create --name "$APP" --resource-group "$RG" --plan "$PLAN" --runtime "NODE:22-lts"

# 5. Configure persistent SQLite storage & startup command
az webapp config appsettings set --name "$APP" --resource-group "$RG" --settings \
  NODE_ENV=production \
  DB_PATH=/home/data/orders.db \
  WEBSITES_ENABLE_APP_SERVICE_STORAGE=true \
  SCM_DO_BUILD_DURING_DEPLOYMENT=false

az webapp config set --name "$APP" --resource-group "$RG" \
  --startup-file "node --no-warnings dist/server/index.js"
```

To enable automatic CI/CD deployment from GitHub Actions on every push to `main`:
1. In GitHub Repo **Settings -> Secrets and variables -> Actions**:
   - Add **Variable** `AZURE_WEBAPP_NAME` = your `$APP` name.
   - Add **Secret** `AZURE_WEBAPP_PUBLISH_PROFILE` = output of:
     ```bash
     az webapp deployment list-publishing-profiles --name "$APP" --resource-group "$RG" --xml
     ```
