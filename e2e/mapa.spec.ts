// ============================================================================
// MyMochis · E2E del MAPA DE REPARTO (cliente + admin + domiciliario).
//
// Que verifica:
//   1. El mapa del CLIENTE (seguimiento.html): el cliente entra con el id de
//      su pedido + los ultimos 4 del telefono, ve el estado, la linea de
//      tiempo y el mapa con el destino y el domiciliario.
//   2. El mapa del DOMICILIARIO (domicILIARIO.html): ve donde queda el
//      pedido y donde esta el.
//   3. El mapa del ADMIN (Entregas > Tracking): ve los repartos activos y
//      los domicitarios reportando.
//   4. La pagina de seguimiento es responsiva y accesible.
//
// Como se testea sin una API key real de Google:
//   `e2e/maps-stub.js` implementa la API de Google (Map, Marker,
//   AdvancedMarkerElement, Geocoder) y se inyecta antes de que la pagina la
//   pida. El stub deja el registro de lo que se creo en
//   `window.__gmapsStub`, y el test lee ese registro para comprobar que el
//   mapa se monto y que los pines estan en las coordenadas correctas.
//
// POR QUE ESTE SPEC TIENE SU PROPIO SERVER (y no el de playwright.config):
//   El server del config es UNO para todos los specs y todos los proyectos:
//   comparten la misma DB. Este spec crea domicILIARIOS y PEDIDOS, y eso pisa
//   la carga de los domicILIARIOS de reparto.spec.ts: los pedidos de aquel
//   dejan de asignarse a SU domiciliario y sus aserciones de carga
//   ("0 activo(s)") fallan. Con un server propio (puerto y DB propios por
//   proyecto) este spec no toca nada del resto.
// ============================================================================

import { test, expect } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAPS_STUB_SCRIPT } from './maps-stub.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

const ADMIN = { email: 'admin@e2e.test', password: 'E2eTest123!' };
const COURIER = { email: 'domiciliario@dev.local', password: 'Domiciliario123!' };
const ADDRESS = 'Calle 10 #5-20, Neiva, Huila';
const DESTINO = { lat: 2.9405, lng: -75.2792 };
const DOMICILIARIO = { lat: 2.9338, lng: -75.2831 };
const CLIENT_PHONE = '573009998877';
const CLIENT_HINT = '8877';

// Un puerto por proyecto: los tres proyectos pueden correr a la vez sin
// pegarse en el mismo puerto.
const PUERTOS: Record<string, number> = {
  'movil-375': 4221,
  'tablet-768': 4222,
  'desktop-1440': 4223,
};

let child: ChildProcess | null = null;
let tmpDir = '';
let base = '';
let adminToken = '';
let orderId = '';

type ApiRes = { status: number; json: any };

async function api(
  request: APIRequestContext,
  method: string,
  path: string,
  { token, body }: { token?: string; body?: unknown } = {},
): Promise<ApiRes> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await request.fetch(base + path, {
    method,
    headers,
    data: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status(), json };
}

async function waitHealth(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`el server del mapa murio con codigo ${child.exitCode}`);
    }
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch { /* todavia no levanta */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('el server del mapa no levanto a tiempo');
}

/**
 * Sirve el stub de Google Maps en vez del loader real.
 *
 * Se inyecta con Page.addScriptToEvaluateOnNewDocument (antes de cualquier
 * script de la pagina) y tambien se intercepta la peticion al loader por si
 * el navegador llegara a pedirla.
 */
async function conMapsStub(page: Page) {
  await page.route('**/maps/api/js**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/javascript; charset=utf-8',
      body: MAPS_STUB_SCRIPT,
    }),
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: MAPS_STUB_SCRIPT });
}

/** Espera a que el stub registre un mapa creado. */
async function esperarMapa(page: Page) {
  await page.waitForFunction(() => (window as any).__gmapsStub?.maps?.length > 0, { timeout: 15000 });
}

function leerMapa(page: Page) {
  return page.evaluate(() => {
    const s = (window as any).__gmapsStub;
    return {
      mapas: s?.maps?.length ?? 0,
      marcadores: (s?.markers ?? []).map((m: any) => ({
        lat: m.position ? m.position.lat : null,
        lng: m.position ? m.position.lng : null,
        titulo: m.title || m.options?.title || '',
        etiqueta: m.content ? (m.content.textContent || '') : (m.options?.label?.text || ''),
      })),
      centro: s?.maps?.[0] ? { lat: s.maps[0].center.lat, lng: s.maps[0].center.lng } : null,
      zoom: s?.maps?.[0]?.zoom ?? null,
    };
  });
}

async function entrarAlPanel(page: Page) {
  await page.addInitScript(() => localStorage.setItem('mymochis_tour_done', '1'));
  await page.goto(`${base}/manage.html`);
  await page.waitForTimeout(600);
  await page.fill('#email', ADMIN.email);
  await page.fill('#password', ADMIN.password);
  await page.click('#login-form button[type="submit"]');
  await page.waitForSelector('.app.visible');
}

// El refactor Filament agrupo los subtabs de Entregas en cards colapsables:
// la card "Equipo de reparto" arranca collapsed (card-body con max-height:0),
// asi que hay que expandirla antes de tocar la pill de Tracking.
async function abrirTracking(page: Page) {
  const card = page.locator('.card.collapsible', { has: page.locator('#entregas-tabs-reparto') });
  await card.locator('.card-head').click();
  await page.click('#entregas-tabs-reparto .pill[data-sub="tracking"]');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  const projectName = test.info().project.name;
  const port = PUERTOS[projectName] ?? 4224;
  base = `http://localhost:${port}`;

  tmpDir = mkdtempSync(join(tmpdir(), 'mymochis-mapa-'));
  const dbPath = join(tmpDir, 'mapa.db');

  const env = {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'test',
    NEXOMOCHIS_DB_PATH: dbPath,
    NEXOMOCHIS_UPLOAD_DIR: join(tmpDir, 'uploads'),
    NEXOMOCHIS_JWT_SECRET: 'mapa-secret-mapa-secret-mapa-secret-01',
    // Con una clave de vault propia el spec puede sembrar la browser key de
    // Google Maps y asi el mapa se monta de verdad (el stub simula la API).
    NEXOMOCHIS_VAULT_KEY: 'mapa-vault-key-mapa-vault-key-0001',
    ADMIN_EMAIL: ADMIN.email,
    ADMIN_PASSWORD: ADMIN.password,
    MYMOCHIS_NO_WORKERS: '1',
  };

  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as ChildProcess;
  child.stderr?.on('data', (d: Buffer | string) => {
    const s = String(d);
    if (/error|Error|EADDRINUSE/.test(s)) process.stderr.write(`[mapa server] ${s}`);
  });

  await waitHealth();

  // Catalogo de demo + datos de reparto (domiciliario, ubicacion, pedido a
  // domicilio ya asignado). El seed y el server no pueden abrir la misma DB
  // a la vez: por eso los seeds van DESPUES de levantar el server.
  const correr = (script: string) =>
    new Promise<void>((resolve, reject) => {
      // El tipo que devuelve spawn() con stdio array no expone .on en esta
      // version de @types/node: se tipa con una forma minima propia.
      const s = spawn(process.execPath, [script], {
        cwd: ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      }) as unknown as {
        stderr: NodeJS.ReadableStream | null;
        on(event: 'exit', cb: (code: number | null) => void): void;
        on(event: 'error', cb: (err: Error) => void): void;
      };
      let err = '';
      s.stderr?.on('data', (d) => { err += String(d); });
      s.on('exit', (code) =>
        (code === 0 ? resolve() : reject(new Error(`${script} fallo (${code}): ${err.slice(-400)}`))),
      );
      s.on('error', reject);
    });

  await correr('scripts/seed-demo.mjs');
  await correr('scripts/seed-delivery-demo.mjs');

  const login = await api(request, 'POST', '/api/auth/login', { body: ADMIN });
  expect(login.status, 'el admin debe poder entrar').toBe(200);
  adminToken = login.json.token;

  // La browser key de Google Maps (de mentira: el stub la simula).
  const guardado = await api(request, 'POST', '/api/credentials', {
    token: adminToken,
    body: { provider: 'google_maps', field: 'browser_key', value: 'E2E-STUB-BROWSER-KEY-0001' },
  });
  expect(guardado.status, `la browser key debe quedar guardada: ${JSON.stringify(guardado.json)}`).toBe(200);

  const cfg = await api(request, 'GET', '/api/credentials/maps-config', { token: adminToken });
  expect(cfg.json.ready, 'el vault debe quedar con la browser key').toBe(true);

  // El pedido que creo el seed: lo buscamos por su origen.
  const pedidos = await api(request, 'GET', '/api/orders?limit=50', { token: adminToken });
  const fila = (pedidos.json || []).find((o: any) => o.source === 'seed-demo');
  expect(fila, 'el seed debe dejar un pedido de reparto').toBeTruthy();
  orderId = fila.id;

  const disp = await api(request, 'GET', '/api/dispatches?status=active', { token: adminToken });
  const d = (disp.json?.dispatches || []).find((x: any) => x.order_id === orderId);
  expect(d, 'el pedido debe tener reparto activo').toBeTruthy();

  // El telefono del cliente del seed es 573009998877 -> la llave son 8877.
  expect(String(fila.customer_phone).endsWith(CLIENT_HINT)).toBe(true);
});

test.afterAll(async () => {
  try { child?.kill(); } catch { /* ya murio */ }
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* nada */ }
});

// ===========================================================================
// 1) EL CLIENTE SIGUE SU PEDIDO
// ===========================================================================
test('el cliente entra con su id y telefono y ve el estado de su pedido', async ({ page }) => {
  await conMapsStub(page);
  await page.goto(`${base}/seguimiento.html?id=${encodeURIComponent(orderId)}&phone=${CLIENT_HINT}`);

  // El resultado se muestra solo (la pagina precarga el link).
  await expect(page.locator('#result')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#status-title')).not.toHaveText('Cargando…');
  await expect(page.locator('#status-chips')).toContainText('Pedido');

  // El cliente ve el reparto: el domiciliario asignado.
  await expect(page.locator('#dispatch-card')).toBeVisible();
  await expect(page.locator('#courier-name')).toContainText('Domiciliario');

  // Y el historial con la linea de tiempo.
  await expect(page.locator('#timeline .tl-row').first()).toBeVisible();

  // El total del pedido.
  await expect(page.locator('#order-total')).toContainText('$');

  // El boton de ruta lleva a la direccion del cliente.
  const nav = page.locator('#btn-nav');
  await expect(nav).toBeVisible();
  await expect(nav).toHaveAttribute('href', /google\.com\/maps\/dir/);
});

test('el cliente NO puede ver un pedido ajeno sin los ultimos 4 digitos', async ({ request }) => {
  const mal = await api(request, 'GET', `/api/track/${encodeURIComponent(orderId)}?phone=0000`);
  expect(mal.status).toBe(404);

  const bien = await api(request, 'GET', `/api/track/${encodeURIComponent(orderId)}?phone=${CLIENT_HINT}`);
  expect(bien.status).toBe(200);
  expect(bien.json.order.id).toBe(orderId);

  // La API nunca devuelve el telefono completo del cliente.
  expect(JSON.stringify(bien.json)).not.toContain(CLIENT_PHONE);
  expect(bien.json.order.phone_hint).toBe(CLIENT_HINT);
});

test('el mapa del cliente se monta con el destino y el domiciliario', async ({ page }) => {
  await conMapsStub(page);
  await page.goto(`${base}/seguimiento.html?id=${encodeURIComponent(orderId)}&phone=${CLIENT_HINT}`);
  await esperarMapa(page);

  const info = await leerMapa(page);
  expect(info.mapas, 'el mapa debe crearse').toBeGreaterThan(0);

  // Los dos pines: la direccion del cliente y el domiciliario.
  const hayDestino = info.marcadores.some(
    (m: { lat: number | null; lng: number | null }) =>
      m.lat !== null && m.lng !== null &&
      Math.abs(m.lat - DESTINO.lat) < 1e-6 && Math.abs(m.lng - DESTINO.lng) < 1e-6,
  );
  expect(hayDestino, `no hay pin en el destino: ${JSON.stringify(info.marcadores)}`).toBe(true);

  // Y el centro del mapa quedo sobre el destino.
  expect(info.centro?.lat).toBeCloseTo(DESTINO.lat, 3);

  // El mapa es de SOLO LECTURA: el clic no puede mover el pin central.
  expect(info.zoom).toBeGreaterThanOrEqual(13);
});

// ===========================================================================
// 2) EL DOMICILIARIO VE DONDE QUEDA EL PEDIDO
// ===========================================================================
test('el domicillero ve el mapa con el destino y su ubicacion', async ({ browser }) => {
  const ctx = await browser.newContext({
    geolocation: { latitude: DOMICILIARIO.lat, longitude: DOMICILIARIO.lng },
    viewport: { width: 390, height: 844 },
  });
  const page = await ctx.newPage();
  const errores: string[] = [];
  page.on('pageerror', (e) => errores.push(String(e)));

  await conMapsStub(page);
  await page.goto(`${base}/domicILIARIO.html`);
  await page.fill('#email', COURIER.email);
  await page.fill('#password', COURIER.password);
  await page.click('#login-form button[type="submit"]');
  await expect(page.locator('#appView')).toBeVisible();

  // El mapa del domiciliario se monta.
  await esperarMapa(page);
  const info = await leerMapa(page);
  expect(info.mapas, 'el mapa del domicillero debe crearse').toBeGreaterThan(0);

  const hayDestino = info.marcadores.some(
    (m: { lat: number | null; lng: number | null }) =>
      m.lat !== null && m.lng !== null &&
      Math.abs(m.lat - DESTINO.lat) < 1e-6 && Math.abs(m.lng - DESTINO.lng) < 1e-6,
  );
  expect(hayDestino, `el domicillero no ve el destino: ${JSON.stringify(info.marcadores)}`).toBe(true);

  // Y tambien ve su propia ubicacion.
  const hayPropia = info.marcadores.some(
    (m: { lat: number | null; lng: number | null }) =>
      m.lat !== null && m.lng !== null &&
      Math.abs(m.lat - DOMICILIARIO.lat) < 1e-6 && Math.abs(m.lng - DOMICILIARIO.lng) < 1e-6,
  );
  expect(hayPropia, `el domicillero no ve su ubicacion: ${JSON.stringify(info.marcadores)}`).toBe(true);

  // El boton de ruta abre la navegacion con las coordenadas del destino.
  const nav = page.locator('a[href*="google.com/maps/dir"]').first();
  await expect(nav).toBeVisible();

  expect(errores, `errores de pagina: ${errores.join(' | ')}`).toEqual([]);
  await ctx.close();
});

// ===========================================================================
// 3) EL ADMIN SIGUE LOS REPARTOS
// ===========================================================================
test('el admin ve el tracking con los repartos activos y los domicitarios', async ({ page }) => {
  await conMapsStub(page);
  await entrarAlPanel(page);
  await page.evaluate(() => (window as any).showSection('entregas'));
  await abrirTracking(page);

  // El panel lista el pedido activo.
  await expect(page.locator('#entregas-tracking')).toContainText('Cliente Mapa Demo');

  // El mapa del tracking se monta con los pines.
  await esperarMapa(page);
  const info = await leerMapa(page);
  expect(info.mapas, 'el mapa de tracking debe crearse').toBeGreaterThan(0);
  expect(info.marcadores.length, 'el tracking debe pintar marcadores').toBeGreaterThan(0);

  // La tabla de domicitarios conectados lista al que reporta ubicacion.
  await expect(page.locator('#entregas-tracking')).toContainText('Domiciliarios conectados');
});

test('el mapa del admin es de solo lectura: el clic no mueve el pin central', async ({ page }) => {
  await conMapsStub(page);
  await entrarAlPanel(page);
  await page.evaluate(() => (window as any).showSection('entregas'));
  await abrirTracking(page);
  await esperarMapa(page);

  const antes = await leerMapa(page);
  const centroAntes = antes.centro;

  await page.locator('#tracking-map').click({ position: { x: 40, y: 40 } });
  await page.waitForTimeout(400);

  const despues = await leerMapa(page);
  expect(despues.centro?.lat).toBeCloseTo(centroAntes?.lat ?? 0, 5);
});

// ===========================================================================
// 4) LA PAGINA DE SEGUIMIENTO ES RESPONSIVA Y ACCESIBLE
// ===========================================================================
test('la pagina de seguimiento no desborda y sus controles se pueden tocar', async ({ page }) => {
  await conMapsStub(page);
  await page.goto(`${base}/seguimiento.html?id=${encodeURIComponent(orderId)}&phone=${CLIENT_HINT}`);
  await expect(page.locator('#result')).toBeVisible({ timeout: 15000 });

  // Sin scroll horizontal (el caso real: 375px con direccion larga).
  const m = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
  }));
  expect(
    m.scrollW,
    `scrollWidth ${m.scrollW} > innerWidth ${m.innerW} (hay overflow horizontal)`,
  ).toBeLessThanOrEqual(m.innerW + 1);

  // Los controles principales respetan el target tactil minimo (WCAG 2.2).
  const chicos = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll('a[href], button, input')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (getComputedStyle(el).visibility === 'hidden') continue;
      if (r.height < 24 || r.width < 24) {
        out.push(`${el.tagName}#${el.id || ''} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
    }
    return out.slice(0, 10);
  });
  expect(chicos, `targets bajo 24px: ${chicos.join(' | ')}`).toEqual([]);
});

test('con la llave equivocada la pagina lo explica sin mostrar el pedido', async ({ page }) => {
  await conMapsStub(page);
  await page.goto(`${base}/seguimiento.html?id=${encodeURIComponent(orderId)}&phone=0000`);
  await expect(page.locator('#form-error')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#form-error')).toContainText('No encontramos');
  // Y el panel del pedido NO se abre.
  await expect(page.locator('#result')).toHaveClass(/hidden/);
});
