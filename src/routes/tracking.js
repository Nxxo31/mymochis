import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { db } from '../db.js';
import { weekdayForDate } from '../lib/business-time.js';
import { useCredential, vaultConfigured } from '../lib/vault.js';
import { priceOrder } from '../lib/pricing.js';
import { releaseReservedStock } from '../lib/stock.js';
import { evaluateDelivery } from '../lib/delivery-rules.js';
import { geocode } from '../lib/geocode.js';

// ============================================================================
// MyMochis · SEGUIMIENTO PUBLICO DEL PEDIDO (spec: "el cliente puede seguir
// su pedido" y "el domiciliario ve a donde queda el pedido").
//
// Que resuelve:
//   El mapa de reparto ya existia para el admin y el domiciliario, pero el
//   CLIENTE no tenia forma de seguir su pedido: /api/orders/:id exige token
//   y la tienda es anonima. Este router es la pieza que faltaba.
//
// Seguridad (fail-closed):
//   El id del pedido NO es un secreto: es visible en la confirmacion de la
//   tienda y viaja en el enlace de WhatsApp. Por eso se pide ADEMAS los
//   ultimos 4 digitos del telefono con el que se hizo el pedido. Sin eso:
//   404, siempre el mismo (no se distingue "no existe" de "no es tuyo").
//
//   Lo que NUNCA sale de aqui:
//     - el telefono completo del cliente (solo los ultimos 4, enmascarado)
//     - el telefono o el nombre completo del domiciliario si el pedido ya
//       termino (solo mientras esta en camino)
//     - las notas internas del pedido
// ============================================================================

const router = Router();

// Frio: 30 intentos por IP y cada 15 minutos. Es una superficie publica.
const trackLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Demasiados intentos. Espera 15 minutos.' },
});

const DISPATCH_LABEL = {
  assigned: 'Asignado a un domiciliario',
  picked_up: 'Recogido',
  on_way: 'En camino',
  delivered: 'Entregado',
  failed: 'No se pudo entregar',
  cancelled: 'Cancelado',
};

const ORDER_LABEL = {
  pending: 'Pedido recibido',
  confirmed: 'Pedido confirmado',
  ready: 'Listo para entregar',
  delivered: 'Entregado',
  cancelled: 'Cancelado',
};

/** Ultimos 4 digitos, comparados en constante simple (no es un hash). */
function phoneHint(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : null;
}

function matchesHint(phone, hint) {
  const expected = phoneHint(phone);
  const given = String(hint || '').replace(/\D/g, '');
  if (!expected || given.length < 4) return false;
  return expected === given.slice(-4);
}

function parseItems(row) {
  const flavors = new Map(db.prepare('SELECT id, name FROM flavors').all().map((f) => [f.id, f.name]));
  const combos = new Map(db.prepare('SELECT id, name FROM combos').all().map((c) => [String(c.id), c.name]));
  let items = {};
  let comboLines = [];
  try { items = JSON.parse(row.items_json || '{}'); } catch {}
  try { comboLines = JSON.parse(row.combos_json || '[]') || []; } catch {}

  const lines = [];
  for (const [id, qty] of Object.entries(items)) {
    const n = Number(qty);
    if (n > 0) lines.push({ name: flavors.get(id) || id, qty: n, type: 'flavor' });
  }
  for (const c of comboLines) {
    const n = Number(c?.qty ?? c?.units ?? 1);
    if (n > 0) lines.push({ name: combos.get(String(c.id ?? c.combo_id)) || String(c.id ?? c.combo_id), qty: n, type: 'combo' });
  }
  return lines;
}

/** Distancia en km entre dos puntos (haversine). */
function haversineKm(a, b) {
  if (!a || !b) return null;
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * GET /api/track/maps-config
 *
 * La browser_key de Google Maps es PUBLICA por diseno: viaja en el HTML de
 * la pagina que la usa y Google la protege por referente HTTP + API. Sin
 * esto el cliente no puede pintar el mapa (el endpoint del admin es
 * admin-only y esta pagina es anonima).
 *
 * No sale ningun otro secreto: solo la browser_key y el map_id, igual que
 * hace /api/credentials/maps-config para el admin.
 */
router.get('/maps-config', (req, res) => {
  const payload = { ready: false, browser_key: null, map_id: null, reason: null };
  if (!vaultConfigured()) {
    payload.reason = 'El mapa todavia no esta configurado.';
    return res.json(payload);
  }
  try {
    const browserKey = useCredential('google_maps', 'browser_key', 'seguimiento del cliente: mapa del reparto');
    const mapId = useCredential('google_maps', 'map_id', 'seguimiento del cliente: mapa del reparto');
    payload.browser_key = browserKey || null;
    payload.map_id = mapId || null;
    payload.ready = Boolean(browserKey);
    if (!browserKey) payload.reason = 'Todavia no hay una API key de Google Maps guardada.';
  } catch {
    payload.reason = 'No pudimos leer la configuracion del mapa.';
  }
  res.json(payload);
});

/**
 * GET /api/track/:id?phone=1234
 *
 * Publico. Devuelve el estado del pedido, el reparto (si lo hay) y las
 * coordenadas para el mapa. 404 si el id no existe o el telefono no
 * coincide — la misma respuesta para los dos casos.
 */
router.get('/:id', trackLimiter, (req, res) => {
  const id = String(req.params.id || '').trim();
  const hint = req.query.phone;
  if (!id) {
    return res.status(400).json({ error: 'bad_request', message: 'Falta el id del pedido.' });
  }

  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!row) {
    return res.status(404).json({ error: 'not_found', message: 'No encontramos ese pedido. Revisá el id y el teléfono.' });
  }
  if (!matchesHint(row.customer_phone, hint)) {
    // Mismo 404 que "no existe": no confirmamos que el pedido exista.
    return res.status(404).json({ error: 'not_found', message: 'No encontramos ese pedido. Revisá el id y el teléfono.' });
  }

  const dispatch = db
    .prepare(
      `SELECT d.*, c.name AS courier_name, c.phone AS courier_phone, c.lat AS courier_lat, c.lng AS courier_lng, c.updated_at AS courier_updated_at
       FROM dispatches d LEFT JOIN couriers c ON c.id = d.courier_id
       WHERE d.order_id = ? ORDER BY d.id DESC LIMIT 1`,
    )
    .get(row.id);

  const lines = parseItems(row);
  const active = dispatch && ['assigned', 'picked_up', 'on_way'].includes(dispatch.status);

  // El punto de entrega: lo ve el cliente (es su casa).
  const destination = row.delivery_lat != null && row.delivery_lng != null
    ? { lat: Number(row.delivery_lat), lng: Number(row.delivery_lng) }
    : null;

  // El punto del domicillero: solo mientras el reparto esta en camino.
  // Un pedido ya entregado no expone donde anda el domiciliario.
  const courierPoint = active && dispatch.courier_lat != null && dispatch.courier_lng != null
    ? { lat: Number(dispatch.courier_lat), lng: Number(dispatch.courier_lng) }
    : null;

  const distanceKm = haversineKm(courierPoint, destination);
  // A 22 km/h por calle de Neiva, mas 4 min de parqueo.
  const etaMinutes = distanceKm != null ? Math.max(1, Math.round((distanceKm / 22) * 60) + 4) : null;

  const timeline = [];
  const push = (at, label, detail) => { if (at) timeline.push({ at, label, detail: detail || null }); };
  push(row.created_at, ORDER_LABEL[row.status] || 'Pedido recibido');
  if (dispatch) {
    push(dispatch.assigned_at, DISPATCH_LABEL.assigned, dispatch.courier_name ? `Con ${dispatch.courier_name}` : null);
    push(dispatch.picked_up_at, DISPATCH_LABEL.picked_up);
    push(dispatch.on_way_at, DISPATCH_LABEL.on_way);
    push(dispatch.delivered_at, DISPATCH_LABEL.delivered);
  }
  timeline.sort((a, b) => String(a.at).localeCompare(String(b.at)));

  res.json({
    order: {
      id: row.id,
      status: row.status,
      status_label: ORDER_LABEL[row.status] || row.status,
      payment_status: row.payment_status,
      delivery_mode: row.delivery_mode,
      pickup_day: row.pickup_day,
      pickup_weekday: row.pickup_day ? weekdayForDate(row.pickup_day) : null,
      total: row.total,
      lines,
      created_at: row.created_at,
      phone_hint: phoneHint(row.customer_phone),
    },
    dispatch: dispatch
      ? {
          id: dispatch.id,
          status: dispatch.status,
          status_label: DISPATCH_LABEL[dispatch.status] || dispatch.status,
          courier_name: active ? dispatch.courier_name : null,
          courier_phone: active ? dispatch.courier_phone : null,
          distance_km: distanceKm != null ? Number(distanceKm.toFixed(2)) : null,
          eta_minutes: etaMinutes,
          assigned_at: dispatch.assigned_at,
          delivered_at: dispatch.delivered_at,
        }
      : null,
    map: {
      destination,
      courier: courierPoint,
      courier_updated_at: courierPoint ? dispatch.courier_updated_at : null,
    },
    timeline,
  });
});

/**
 * PATCH /api/track/:id?phone=1234
 *
 * Que el cliente RECTIFIQUE su pedido: cambiar cantidades, quitar o agregar
 * sabores, corregir la direccion o las notas, antes de que el pedido salga a
 * produccion.
 *
 * Reglas (todas fail-closed):
 *   - misma llave que el GET: id + ultimos 4 del telefono. Sin ella: 404.
 *   - solo si el pedido sigue `pending` y NO se ha cobrado: un pedido ya
 *     pagado o ya recogido no se toca (el stock ya esta comprometido).
 *   - el total SIEMPRE se recalcula en el server: el cliente no puede
 *     mandar su propio total.
 *   - la reserva de stock se ajusta en una transaccion: si lo nuevo no cabe,
 *     se devuelve 409 y el pedido queda como estaba.
 *   - NO se puede cambiar el nombre ni el telefono (son la identidad del
 *     pedido y de la conversacion con el negocio).
 */
router.patch('/:id', trackLimiter, async (req, res) => {
  const id = String(req.params.id || '').trim();
  const hint = req.query.phone;
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  if (!order || !matchesHint(order.customer_phone, hint)) {
    return res.status(404).json({ error: 'not_found', message: 'No encontramos ese pedido. Revisá el id y el teléfono.' });
  }

  // ¿Aun se puede tocar?
  if (order.status !== 'pending') {
    return res.status(409).json({
      error: 'not_rectifiable',
      message: `Este pedido ya está ${order.status === 'cancelled' ? 'cancelado' : 'en proceso'} y no se puede modificar. Escríbenos por WhatsApp.`,
    });
  }
  if (order.payment_status === 'paid' || order.cod_state === 'collected') {
    return res.status(409).json({ error: 'already_paid', message: 'Este pedido ya está pagado: pedinos el cambio por WhatsApp.' });
  }
  const dispatch = db
    .prepare('SELECT * FROM dispatches WHERE order_id = ? ORDER BY id DESC LIMIT 1')
    .get(order.id);
  if (dispatch && ['picked_up', 'on_way', 'delivered'].includes(dispatch.status)) {
    return res.status(409).json({ error: 'already_out', message: 'Tu pedido ya salió a reparto: pedinos el cambio por WhatsApp.' });
  }

  const body = req.body || {};

  // ---- Que se rectifica --------------------------------------------------
  let items = {};
  let combos = [];
  try { items = JSON.parse(order.items_json || '{}'); } catch {}
  try { combos = JSON.parse(order.combos_json || '[]') || []; } catch {}

  if (body.items && typeof body.items === 'object') {
    const next = {};
    for (const [k, v] of Object.entries(body.items)) {
      const n = Math.floor(Number(v));
      if (Number.isFinite(n) && n > 0) next[String(k)] = n;
    }
    items = next;
  }
  if (Array.isArray(body.combos)) {
    combos = body.combos
      .filter((c) => Math.floor(Number(c?.qty)) > 0)
      .map((c) => ({ id: c.id, qty: Math.floor(Number(c.qty)), name: c.name || null }));
  }
  if (!Object.keys(items).length && !combos.length) {
    return res.status(400).json({ error: 'no_items', message: 'El pedido no puede quedar vacío.' });
  }

  // ---- Precio autoritativo (el cliente no manda el total) ----------------
  const priced = priceOrder({ items, combos, deliveryFee: 0 });
  if (priced.errors.length) {
    return res.status(400).json({ error: 'invalid_catalog_items', message: 'Ese pedido tiene productos que no existen en el catálogo.', details: priced.errors });
  }
  const subtotal = priced.lines.reduce((acc, l) => acc + l.subtotal, 0);

  // ---- Domicilio: si cambio la direccion, se vuelve a cotizar ------------
  let deliveryFee = Number(order.delivery_fee_cents || 0);
  let lat = order.delivery_lat;
  let lng = order.delivery_lng;
  let deliveryAddress = order.delivery_address;

  const nuevaDireccion = typeof body.delivery_address === 'string' ? body.delivery_address.trim() : '';
  if (nuevaDireccion && nuevaDireccion !== order.delivery_address) {
    const config = db.prepare('SELECT * FROM config WHERE id = 1').get() || {};
    let rules = [];
    try { rules = db.prepare('SELECT * FROM delivery_free_rules WHERE active = 1 ORDER BY id').all(); } catch {}
    const punto = await geocode(nuevaDireccion);
    if (!punto) {
      return res.status(400).json({ error: 'address_not_found', message: 'No encontramos esa dirección. Escríbenos por WhatsApp.' });
    }
    const evaluation = evaluateDelivery({
      config,
      geo: { lat: Number(punto.lat), lng: Number(punto.lng) },
      address: nuevaDireccion,
      rules,
      subtotalCents: subtotal,
    });
    if (!evaluation.ok) {
      return res.status(400).json({ error: evaluation.error || 'delivery_not_available', message: evaluation.message || 'Esa dirección no tiene domicilio.' });
    }
    deliveryFee = Number(evaluation.fee_cents || 0);
    lat = punto.lat;
    lng = punto.lng;
    deliveryAddress = nuevaDireccion;
  }

  const total = subtotal + deliveryFee;

  // ---- Reserva: libera lo viejo, reserva lo nuevo, todo en una transaccion
  const nuevoItemsJson = JSON.stringify(items);
  const nuevoCombosJson = JSON.stringify(combos);
  const notas = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : order.notes;

  try {
    db.exec('BEGIN IMMEDIATE');
    // 1) Se libera la reserva anterior.
    releaseReservedStock(order);

    // 2) Se reserva la nueva (mismo WHERE atomico que usa POST /api/orders).
    const windowId = order.release_window_id;
    if (windowId != null) {
      const resvItem = db.prepare(`
        UPDATE release_items
        SET units_reserved = units_reserved + ?
        WHERE window_id = ? AND flavor_id = ?
          AND (units_available < 0 OR (units_available - units_reserved - units_sold) >= ?)
      `);
      for (const [fid, qty] of Object.entries(items)) {
        const r = resvItem.run(qty, windowId, String(fid), qty);
        if (r.changes !== 1) throw new Error(`stock:${fid}`);
      }
    }
    const resvCombo = db.prepare(`
      UPDATE combos
      SET units_reserved = units_reserved + ?
      WHERE id = ?
        AND (units_available < 0 OR (units_available - units_reserved - units_sold) >= ?)
    `);
    for (const c of combos) {
      const comboId = Number(c.id);
      const qty = Number(c.qty);
      if (!comboId || !(qty > 0)) continue;
      const r = resvCombo.run(qty, comboId, qty);
      if (r.changes !== 1) throw new Error(`stock_combo:${comboId}`);
    }

    // 3) Se escribe el pedido.
    db.prepare(`
      UPDATE orders
      SET items_json = ?, combos_json = ?, total = ?, notes = ?,
          delivery_address = ?, delivery_lat = ?, delivery_lng = ?,
          delivery_fee_cents = ?, updated_at = ?
      WHERE id = ?
    `).run(
      nuevoItemsJson,
      nuevoCombosJson,
      total,
      notas,
      deliveryAddress,
      lat,
      lng,
      deliveryFee,
      new Date().toISOString(),
      order.id,
    );

    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* la transaccion ya pudo cerrarse */ }
    const stock = String(e.message || '').startsWith('stock');
    return res.status(stock ? 409 : 500).json(
      stock
        ? { error: 'insufficient_stock', message: 'No hay stock suficiente para ese cambio. Probá con menos unidades.' }
        : { error: 'update_failed', message: 'No pudimos aplicar el cambio. Probá de nuevo.' },
    );
  }

  const nuevo = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  res.json({
    ok: true,
    order: {
      id: nuevo.id,
      status: nuevo.status,
      status_label: ORDER_LABEL[nuevo.status] || nuevo.status,
      payment_status: nuevo.payment_status,
      delivery_mode: nuevo.delivery_mode,
      pickup_day: nuevo.pickup_day,
      total: nuevo.total,
      lines: parseItems(nuevo),
      created_at: nuevo.created_at,
      phone_hint: phoneHint(nuevo.customer_phone),
    },
  });
});

export default router;
