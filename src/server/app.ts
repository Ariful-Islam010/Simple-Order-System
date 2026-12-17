import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import {
  listAuditLogs,
  listOrders,
  listProducts,
  mapOrderRow,
  resetDemoData
} from './db.js';
import { clampSimulatedDelay, processCreateOrder } from './orderService.js';

export interface CreateAppOptions {
  db: DatabaseSync;
  publicDir?: string;
}

export function createApp({ db, publicDir }: CreateAppOptions): express.Express {
  const app = express();
  const startedAt = Date.now();

  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: false
    })
  );
  app.use(cors());
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const dbCheck = db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    res.json({
      status: 'ok',
      service: 'simple-order-system',
      db: dbCheck?.ok === 1 ? 'connected' : 'error',
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/products', (_req: Request, res: Response) => {
    res.json({ products: listProducts(db) });
  });

  app.get('/api/orders', (_req: Request, res: Response) => {
    res.json({
      orders: listOrders(db, 30),
      auditLogs: listAuditLogs(db, 40)
    });
  });

  app.get('/api/orders/session/:sessionId', (req: Request, res: Response) => {
    const sessionId = String(req.params.sessionId ?? '').trim();
    if (!sessionId) {
      res.status(400).json({ error: 'Bad Request', message: 'Missing sessionId.' });
      return;
    }

    const row = db
      .prepare('SELECT * FROM orders WHERE checkout_session_id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Not Found', message: 'No order found for this checkout session.' });
      return;
    }

    res.json({ order: mapOrderRow(row) });
  });

  app.post('/api/orders', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const idempotencyKey = req.header('Idempotency-Key') ?? req.header('X-Idempotency-Key');
      const simulatedDelayMs = clampSimulatedDelay(req.header('X-Simulate-Slow-Network-Ms'));

      const result = await processCreateOrder(db, {
        idempotencyKey,
        rawBody: req.body,
        simulatedDelayMs
      });

      if (result.headers) {
        for (const [headerName, headerValue] of Object.entries(result.headers)) {
          res.setHeader(headerName, headerValue);
        }
      }

      res.status(result.httpStatus).json(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/demo/reset', (_req: Request, res: Response) => {
    resetDemoData(db);
    res.json({
      status: 'reset',
      products: listProducts(db),
      orders: [],
      auditLogs: []
    });
  });

  const resolvedPublicDir = publicDir ?? path.resolve(process.cwd(), 'dist', 'public');
  if (fs.existsSync(resolvedPublicDir)) {
    app.use(express.static(resolvedPublicDir));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(resolvedPublicDir, 'index.html'));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({
        error: 'Bad Request',
        code: 'VALIDATION_ERROR',
        message: 'Malformed JSON request body.'
      });
      return;
    }

    console.error('[server error]', err);
    res.status(500).json({
      error: 'Internal Server Error',
      code: 'INTERNAL_ERROR',
      message: 'Unexpected server error while processing order.'
    });
  });

  return app;
}
