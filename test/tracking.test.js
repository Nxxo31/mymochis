// MyMochis · SEGUIMIENTO PUBLICO DEL PEDIDO (spec: "el cliente puede seguir
// su pedido" y "el domiciliario ve a donde queda el pedido").
//
// Contrato que queda fijado aqui:
//
//   - GET /api/track/:id sin la llave (ultimos 4 del telefono) -> 404
//   - el id del pedido NO es un secreto: la llave son los ultimos 4 digitos
//   - la API nunca devuelve el telefono completo del cliente
//   - el reparto activo SÍ se expone: nombre del domiciliario, su ubicacion
//     y el punto de entrega (es la casa del cliente)
//   - un reparto ya terminado NO expone donde anda el domiciliario
//   - la linea de tiempo va en orden y con las marcas de tiempo reales
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTestDb, writeTx } from './helpers/db.js';
import { fechaNegocio, diaSemanaFecha } from './helpers/business-date.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = 4196;   // libre (ver la lista de puertos en courier-dispatch.test.js)
const BASE = `http://localhost:${PORT}`;
const ADMIN_EMAIL = 'admin@track.local';
const ADMIN_PASSWORD = 'TrackAdmin123!';

const ADDRESS = 'Calle 10 #5-20, Neiva, Huila';
const DESTINO = { lat: 2.9405, lng: -75.2792 };
const DOMICILIARIO = { lat: 2.9338, lng: -75.2831 };
const CLIENT_PHONE = '573009998877';
const HINT = '8877';

let child, tmpDir, token, dbPath;
let orderId = '';
let dispatchId = 0;

async function waitReady(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      throw new Error(`el server murio con codigo ${child.exitCode}`);
    }
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* todavia no levanta */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('el server no levanto a tiempo');
}

async function api(method, path, { token: t, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (t) headers.Authorization = `Bearer ${t}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, json };
}

before(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), 'mymochis-track-'));
  dbPath = join(tmpDir, 'track.db');

  const env = {
    ...process.env,
    PORT: String(PORT),
    NODE_ENV: 'test',
    NEXOMOCHIS_DB_PATH: dbPath,
    NEXOMOCHIS_UPLOAD_DIR: join(tmpDir, 'uploads'),
    NEXOMOCHIS_JWT_SECRET: 'track-secret-track-secret-track-secret-01',
    NEXOMOCHIS_VAULT_KEY: 'track-vault-key-track-vault-key-0001',
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    MYMOCHIS_NO_WORKERS: '1',
  };

  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (d) => {
    const s = String(d);
    if (/error|Error|EADDRINUSE/.test(s)) process.stderr.write(`[track server] ${s}`);
  });

  await waitReady();

  // Catalogo de demo: sin sabores no hay producto que pedir y el pedido se
  // rechaza con invalid_catalog_items. El seed y el server NUNCA pueden
  // coexistir (los dos abririan la misma DB): por eso va DESPUES de levantar.
  await new Promise((resolve, reject) => {
    const s = spawn(process.execPath, ['scripts/seed-demo.mjs'], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    s.stderr.on('data', (d) => { err += String(d); });
    s.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`seed fallo (${code}): ${err.slice(-300)}`))));
    s.on('error', reject);
  });

  const login = await api('POST', '/api/auth/login', { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  assert.equal(login.status, 200, 'el admin debe poder entrar');
  token = login.json.token;

  // La direccion del cliente precacheada (sin Nominatim).
  const db = openTestDb(dbPath);
  writeTx(db, () => {
    db.prepare(
      `INSERT INTO geocoded_addresses (raw_address, lat, lng, display_name, lookup_count)
       VALUES (?, ?, ?, ?, 1)`,
    ).run(ADDRESS, DESTINO.lat, DESTINO.lng, 'Cra 10 #5-20, Neiva, Huila');
  });
  db.close();

  // Domicilio inmediato con zona en Neiva.
  await api('PUT', '/api/delivery-config', {
    token,
    body: {
      delivery_immediate_enabled: 1,
      delivery_immediate_fee_cents: 3000,
      delivery_immediate_base_fare_cents: 0,
      delivery_immediate_price_per_km_cents: 0,
      delivery_immediate_min_order_cents: 0,
      delivery_immediate_radius_km: 8,
      delivery_zone_center_lat: 2.9273,
      delivery_zone_center_lng: -75.2898,
    },
  });

  // Fecha y dia de semana en hora de negocio — el MISMO reloj que valida el
  // server. toISOString() es UTC y getDay() es local: mezclarlos hace que la
  // suite falle de noche (no_delivery_schedule).
  const hoyISO = fechaNegocio(0);
  const hoy = diaSemanaFecha(hoyISO);
  const horarios = await api('GET', '/api/delivery-schedule', { token });
  const existente = (horarios.json || []).find((h) => h.day_of_week === hoy);
  const cuerpo = {
    day_of_week: hoy,
    mode: 'both',
    start_time: '08:00',
    end_time: '20:00',
    cutoff_offset_hours: 0,
    active: 1,
  };
  if (existente) {
    await api('PUT', `/api/delivery-schedule/${existente.id}`, { token, body: cuerpo });
  } else {
    await api('POST', '/api/delivery-schedule', { token, body: cuerpo });
  }

  // Ventana de release abierta para hoy con stock.
  const publico = await api('GET', '/api/public/');
  const ventanas = publico.json?.release_windows || [];
  if (!ventanas.some((w) => w.release_date === hoyISO)) {
    const items = (publico.json?.flavors || []).map((f) => ({ flavor_id: f.id, units_available: 30 }));
    await api('POST', '/api/release-windows', {
      token,
      body: { release_date: hoyISO, cutoff_at: `${hoyISO} 23:59:59`, status: 'open', notes: 'track test', items },
    });
  }

  // El domiciliario (con cuenta de portal) reporta su ubicacion.
  await api('POST', '/api/couriers', {
    token,
    body: {
      name: 'Domiciliario Track',
      phone: '573001112233',
      email: 'dom@track.local',
      password: 'Domiciliario123!',
      lat: DOMICILIARIO.lat,
      lng: DOMICILIARIO.lng,
      max_radius_km: 15,
      base_fare_cents: 3500,
      price_per_km_cents: 1600,
    },
  });
  const cl = await api('POST', '/api/courier/login', { body: { email: 'dom@track.local', password: 'Domiciliario123!' } });
  assert.equal(cl.status, 200, 'el domicillero debe poder entrar');
  await api('POST', '/api/courier/location', {
    token: cl.json.token,
    body: { lat: DOMICILIARIO.lat, lng: DOMICILIARIO.lng, accuracy: 10 },
  });

  // El pedido a domicilio: se autoasigna.
  orderId = `TRACK-${Date.now().toString(36)}`;
  const pedido = await api('POST', '/api/orders', {
    body: {
      id: orderId,
      customer_name: 'Cliente Track',
      customer_phone: CLIENT_PHONE,
      pickup_day: hoyISO,
      items: { 'clasico-fresa': 1 },
      combos: [],
      total: 8000,
      source: 'test',
      delivery_mode: 'immediate',
      delivery_address: ADDRESS,
    },
  });
  assert.equal(pedido.status, 201, `el pedido debe crearse: ${JSON.stringify(pedido.json)}`);
  assert.ok(pedido.json.dispatch, 'el pedido debe quedar asignado');
  assert.equal(pedido.json.dispatch.assigned, true);
  dispatchId = pedido.json.dispatch.dispatch.id;
});

after(async () => {
  try { child?.kill(); } catch { /* ya murio */ }
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* nada */ }
});

// ===========================================================================
test('sin la llave (ultimos 4 del telefono) el seguimiento responde 404', async () => {
  const sinLlave = await api('GET', `/api/track/${encodeURIComponent(orderId)}`);
  assert.equal(sinLlave.status, 404, 'sin la llave no debe responder');

  const llaveErrada = await api('GET', `/api/track/${encodeURIComponent(orderId)}?phone=0000`);
  assert.equal(llaveErrada.status, 404, 'con la llave equivocada no debe responder');
});

test('el id inexistente y la llave errada dan la MISMA respuesta', async () => {
  const inexistente = await api('GET', '/api/track/no-existe-este-pedido?phone=0000');
  const llaveErrada = await api('GET', `/api/track/${encodeURIComponent(orderId)}?phone=0000`);
  assert.equal(inexistente.status, llaveErrada.status);
  assert.equal(inexistente.json.message, llaveErrada.json.message,
    'la respuesta no puede confirmar si el pedido existe');
});

test('con la llave correcta el cliente ve su pedido', async () => {
  const res = await api('GET', `/api/track/${encodeURIComponent(orderId)}?phone=${HINT}`);
  assert.equal(res.status, 200);
  assert.equal(res.json.order.id, orderId);
  assert.equal(res.json.order.status, 'pending');
  assert.equal(res.json.order.phone_hint, HINT);
  assert.ok(res.json.order.lines.length > 0, 'debe listar las lineas del pedido');
});

test('la API NUNCA devuelve el telefono completo del cliente', async () => {
  const res = await api('GET', `/api/track/${encodeURIComponent(orderId)}?phone=${HINT}`);
  const crudo = JSON.stringify(res.json);
  assert.ok(!crudo.includes(CLIENT_PHONE), `el telefono completo se filtra: ${crudo}`);
  assert.ok(!crudo.includes('3009999887'), 'el telefono sin prefijo tampoco puede salir');
});

test('el reparto activo si se expone: nombre, ubicacion y punto de entrega', async () => {
  const res = await api('GET', `/api/track/${encodeURIComponent(orderId)}?phone=${HINT}`);
  assert.ok(res.json.dispatch, 'debe traer el reparto');
  assert.equal(res.json.dispatch.status, 'assigned');
  assert.equal(res.json.dispatch.courier_name, 'Domiciliario Track');

  // El punto de entrega (la casa del cliente).
  assert.ok(res.json.map.destination, 'debe traer el destino');
  assert.ok(Math.abs(res.json.map.destination.lat - DESTINO.lat) < 1e-6);
  assert.ok(Math.abs(res.json.map.destination.lng - DESTINO.lng) < 1e-6);

  // La ubicacion del domiciliario.
  assert.ok(res.json.map.courier, 'debe traer la ubicacion del domiciliario');
  assert.ok(Math.abs(res.json.map.courier.lat - DOMICILIARIO.lat) < 1e-6);

  // Y la distancia con la ETA.
  assert.ok(res.json.dispatch.distance_km > 0, 'debe traer la distancia');
  assert.ok(res.json.dispatch.eta_minutes >= 1, 'debe traer una ETA');
});

test('la linea de tiempo va en orden y tiene las marcas reales', async () => {
  const res = await api('GET', `/api/track/${encodeURIComponent(orderId)}?phone=${HINT}`);
  const tl = res.json.timeline;
  assert.ok(tl.length >= 2, `la linea de tiempo debe tener al menos 2 hitos: ${JSON.stringify(tl)}`);
  for (let i = 1; i < tl.length; i++) {
    assert.ok(
      String(tl[i].at) >= String(tl[i - 1].at),
      `la linea de tiempo no esta en orden: ${JSON.stringify(tl)}`,
    );
  }
  assert.ok(tl.every((t) => t.label && t.at), 'cada hito lleva etiqueta y fecha');
});

test('un reparto ya terminado NO expone donde anda el domiciliario', async () => {
  // El domicillero lleva el reparto hasta el final.
  const cl = await api('POST', '/api/courier/login', { body: { email: 'dom@track.local', password: 'Domiciliario123!' } });
  const ctoken = cl.json.token;
  for (const estado of ['picked_up', 'on_way', 'delivered']) {
    const r = await api('POST', `/api/courier/dispatch/${dispatchId}/status`, {
      token: ctoken,
      body: { status: estado },
    });
    assert.equal(r.status, 200, `el estado ${estado} debe:apply: ${JSON.stringify(r.json)}`);
  }

  const res = await api('GET', `/api/track/${encodeURIComponent(orderId)}?phone=${HINT}`);
  assert.equal(res.status, 200);
  assert.equal(res.json.dispatch.status, 'delivered');
  // Sin domiciliario en camino no se expone su ubicacion ni su nombre.
  assert.equal(res.json.map.courier, null, 'la ubicacion del domicillero no se expone al terminar');
  assert.equal(res.json.dispatch.courier_name, null, 'el nombre del domicillero no se expone al terminar');
  assert.equal(res.json.dispatch.courier_phone, null, 'el telefono del domicillero no se expone al terminar');
  // Pero el punto de entrega sigue: es la casa del cliente.
  assert.ok(res.json.map.destination, 'el destino sigue visible');
});

test('maps-config publico devuelve la browser key y nada mas', async () => {
  const res = await api('GET', '/api/track/maps-config');
  assert.equal(res.status, 200);
  assert.equal(res.json.ready, false, 'sin key guardada no esta listo');
  assert.equal(res.json.browser_key, null);

  // Con la key guardada, el endpoint publico la devuelve (es publica por
  // diseno: Google la publica en el HTML de la pagina que la usa).
  const guardado = await api('POST', '/api/credentials', {
    token,
    body: { provider: 'google_maps', field: 'browser_key', value: 'TEST-BROWSER-KEY-0001' },
  });
  assert.equal(guardado.status, 200);

  const conKey = await api('GET', '/api/track/maps-config');
  assert.equal(conKey.status, 200);
  assert.equal(conKey.json.ready, true);
  assert.equal(conKey.json.browser_key, 'TEST-BROWSER-KEY-0001');

  // Pero NINGUN otro secreto sale por ahi.
  const crudo = JSON.stringify(conKey.json);
  assert.ok(!/secret|password|token/i.test(crudo), `el endpoint publico no debe traer otras cosas: ${crudo}`);
});
