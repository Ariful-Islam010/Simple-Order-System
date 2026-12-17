import path from 'node:path';
import { createApp } from './app.js';
import { createDatabase } from './db.js';

const port = Number(process.env.PORT ?? 3001);
const db = createDatabase();
const publicDir = path.resolve(process.cwd(), 'dist', 'public');
const app = createApp({ db, publicDir });

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Simple Order System API listening on http://0.0.0.0:${port}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
