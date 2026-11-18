import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init } from './src/db.js';
import { registerAdapter } from './src/lib/payments/adapter.js';
import { registerPaymentConsumers } from './src/lib/payments/consumers.js';
import { indexOrderTotals } from './src/lib/payments/index.js';
import { MockAdapter } from './src/lib/payments/adapters/mock.js';
import { NequiAdapter } from './src/lib/payments/adapters/nequi.js';
import { WompiAdapter } from './src/lib/payments/adapters/wompi.js';
import phoneVerificationsRoutes from './src/routes/phone-verifications.js';
import auditRoutes from './src/routes/audit.js';
import authRoutes from './src/routes/auth.js';
import meRoutes from './src/routes/me.js';
import configRoutes from './src/routes/config.js';
import flavorsRoutes from './src/routes/flavors.js';
import productsRoutes from './src/routes/products.js';
import combosRoutes from './src/routes/combos.js';
import ordersRoutes from './src/routes/orders.js';
import trackingRoutes from './src/routes/tracking.js';
import recipientsRoutes from './src/routes/recipients.js';
import promosRoutes from './src/routes/promos.js';
import socialRoutes from './src/routes/social.js';
import metricsRoutes from './src/routes/metrics.js';
import inventoryRoutes from './src/routes/inventory.js';
import reportsRoutes from './src/routes/reports.js';
import categoriesRoutes from './src/routes/categories.js';
import deliveryConfigRoutes from './src/routes/delivery-config.js';
import deliveryRulesRoutes from './src/routes/delivery-rules.js';
import deliveryRoutes from './src/routes/delivery.js';
import couriersRoutes from './src/routes/couriers.js';
import courierRoutes from './src/routes/courier.js';
import dispatchesRoutes from './src/routes/dispatches.js';
import eventsRoutes from './src/routes/events.js';
import productionRoutes from './src/routes/production.js';
import deliveryScheduleRoutes from './src/routes/delivery-schedule.js';
import paymentMethodsRoutes from './src/routes/payment-methods.js';
import payoutAccountsRoutes from './src/routes/payout-accounts.js';
import releaseWindowsRoutes from './src/routes/release-windows.js';
import publicRoutes from './src/routes/public.js';
import uploadsRoutes from './src/routes/uploads.js';
import usersRoutes from './src/routes/users.js';
import paymentsRoutes from './src/routes/payments.js';
import webhooksRoutes from './src/routes/webhooks.js';
import credentialsRoutes from './src/routes/credentials.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, 'public');
const UPLOAD_DIR = process.env.NEXOMOCHIS_UPLOAD_DIR || join(__dirname, 'data', 'uploads');

const PORT = Number(process.env.PORT || 3737);
const CORS_ORIGIN = process.env.NEXOMOCHIS_CORS || '*';

init();

// Registrar adapters de pagos (Spec §22.9)
//
// El MockAdapter tiene el secreto de firma 'mock-secret' como default (esta
// literal en el repo). Con el adapter registrado, cualquiera que firmara un
// "pago aprobado" con esa palabra pasaria la verificacion y marcaria un pedido
// como pagado. Verificado 2026-10-21: POST /api/webhooks/mock firmado con
// 'mock-secret' -> 200 y el evento se acepta.
//
// El mock es necesario en dev (los tests de pagos lo usan) y es un agujero en
// produccion. Se decide por el secreto, no por NODE_ENV: que cada despliegue
// decida explicitamente si el mock existe. Sin secreto en produccion, el
// server NO ARRANCA, en vez de arrancar con un default que nunca falla.
const PAYMENT_MOCK_SECRET = process.env.PAYMENT_MOCK_WEBHOOK_SECRET;
const ALLOW_MOCK_PAYMENTS = Boolean(PAYMENT_MOCK_SECRET) || process.env.NODE_ENV !== 'production';

if (ALLOW_MOCK_PAYMENTS) {
  registerAdapter(new MockAdapter(PAYMENT_MOCK_SECRET ? { webhookSecret: PAYMENT_MOCK_SECRET } : {}));
} else {
  console.error(
    '[server] produccion sin el MockAdapter: define PAYMENT_MOCK_WEBHOOK_SECRET si de verdad lo quieres ' +
    '(firmar con "mock-secret" permitiria marcar pedidos como pagados sin mover dinero) o arranca con NODE_ENV != production'
  );
  process.exit(1);
}
registerAdapter(new NequiAdapter());
registerAdapter(new WompiAdapter());

// Registrar consumers del outbox (Spec §22.7). Sin esto el relay marcaba cada
// evento como publicado sin ejecutar nada — bug #4 de la auditoría 2026-10-20.
const consumerCount = registerPaymentConsumers();

// Indexar totales de pedidos para validar montos en POST /api/payments.
const indexedOrders = indexOrderTotals();

const app = express();

app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://maps.googleapis.com'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      connectSrc: ["'self'", 'https://maps.googleapis.com'],
      mediaSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameSrc: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      baseUri: ["'self'"],
      manifestSrc: ["'self'"],
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  crossOriginResourcePolicy: { policy: 'same-site' },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  hsts: { maxAge: 15552000, includeSubDomains: true, preload: false },
  noSniff: true,
  frameguard: { action: 'deny' },
  xssFilter: true,
  hidePoweredBy: true,
}));

app.use((req, res, next) => {
  // geolocation=(self): el portal del domicillero reporta su posicion con
  // esa API, y de ella dependen la asignacion por distancia y el precio de
  // recogida. Con geolocation=() el boton "Enviar ubicacion" no podia funcionar.
  res.setHeader('Permissions-Policy', 'geolocation=(self), microphone=(), camera=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()');
  res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// En modo test (el server del E2E) los limites se apagan: los tres
// proyectos de Playwright golpean el mismo server en rafaga y el rate limit
// hace fallar los specs por motivos que no son del producto.
const IS_TEST = process.env.NODE_ENV === 'test';

const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: IS_TEST ? 100000 : 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Demasiadas solicitudes, intenta en un minuto' },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: IS_TEST ? 100000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'rate_limited', message: 'Demasiados intentos, espera 15 minutos' },
});

const uploadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Demasiadas subidas, intenta más tarde' },
});

app.use('/api/', generalLimiter);
app.use('/api/auth', authLimiter);
app.use('/api/uploads', uploadLimiter);

app.use(express.json({
  limit: '256kb',
  verify: (req, _res, buf) => {
    // Capture raw body so /api/webhooks can verify provider signatures.
    if (Buffer.isBuffer(buf)) req.rawBody = buf;
  },
}));

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'mymochis', version: '2.1.0', ts: new Date().toISOString() }));

app.use('/api/webhooks', webhooksRoutes);

app.use('/api/auth', authRoutes);
app.use('/api/me', meRoutes);
app.use('/api/config', configRoutes);
app.use('/api/delivery-config', deliveryConfigRoutes);
app.use('/api/delivery-rules', deliveryRulesRoutes);
app.use('/api/delivery', deliveryRoutes);
app.use('/api/couriers', couriersRoutes);
app.use('/api/courier', courierRoutes);
app.use('/api/dispatches', dispatchesRoutes);
app.use('/api/events', eventsRoutes);
app.use('/api/production', productionRoutes);
app.use('/api/delivery-schedule', deliveryScheduleRoutes);
app.use('/api/flavors', flavorsRoutes);
app.use('/api/products', productsRoutes);
app.use('/api/combos', combosRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/orders', ordersRoutes);
app.use('/api/track', trackingRoutes);
app.use('/api/recipients', recipientsRoutes);
app.use('/api/payment-methods', paymentMethodsRoutes);
app.use('/api/payout-accounts', payoutAccountsRoutes);
app.use('/api/promos', promosRoutes);
app.use('/api/release-windows', releaseWindowsRoutes);
app.use('/api/social', socialRoutes);
app.use('/api/metrics', metricsRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/uploads', uploadsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/payments', paymentsRoutes);
app.use('/api/phone-verifications', phoneVerificationsRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/credentials', credentialsRoutes);

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true, setHeaders: (res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
}}));

app.use(['/_headers', '/_redirects'], (req, res) => res.status(404).end());

app.use(express.static(PUBLIC_DIR, {
  extensions: ['html'],
  maxAge: '5m',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  },
}));

app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not_found' });
  res.sendFile(join(PUBLIC_DIR, 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('[error]', err.stack || err);
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid_json' });
  res.status(err.status || 500).json({ error: 'internal', message: err.message });
});

app.listen(PORT, () => {
  console.log(`[mymochis] listening on http://localhost:${PORT}`);
  console.log(`[mymochis] static: ${PUBLIC_DIR}`);
  console.log(`[mymochis] uploads: ${UPLOAD_DIR}`);
  console.log(`[mymochis] security: helmet + rate-limit active`);

  // Workers async (Spec §22.7, §22.8, §22.11) — arrancan con el server.
  // Desactivar con MYMOCHIS_NO_WORKERS=1 si se quiere correr standalone.
  console.log(`[mymochis] payments: ${consumerCount} consumers registrados, ${indexedOrders} pedidos indexados`);
  if (process.env.MYMOCHIS_NO_WORKERS !== '1') {
    const workers = [
      ['outbox-relay', () => import('./worker/payments/outbox-relay.mjs').then(m => m.startOutboxRelay({ intervalMs: Number(process.env.MYMOCHIS_OUTBOX_RELAY_INTERVAL_MS || 30000) }))],
      ['event-processor', () => import('./worker/payments/process-events.mjs').then(m => m.startEventProcessor())],
      ['reconciler', () => import('./worker/payments/reconciler.mjs').then(m => m.startReconciler())],
      ['ig-sync', () => import('./worker/social/ig-sync.mjs').then(m => m.startIgSync())],
    ];
    for (const [name, start] of workers) {
      start().catch(e => console.error(`[${name}] failed to start:`, e.message));
    }
  }
});
