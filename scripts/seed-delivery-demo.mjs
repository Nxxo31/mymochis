// MyMochis · datos de prueba para el mapa de reparto (tracking).
//
// Que siembra, contra el server HTTP real (no la DB directo, para que el
// pedido pase por el MISMO camino que un pedido de verdad):
//   1. el domicilio inmediato encendido + centro de zona en Neiva
//   2. un horario de reparto para HOY (el reparto inmediato exige horario)
//   3. un domiciliario con cuenta de portal y ubicacion (lat/lng)
//   4. un pedido a domicilio que se autoasigna a ese domiciliario
//   5. la direccion del cliente precacheada (sin Nominatim: sin red)
//
// Uso:
//   node scripts/seed-delivery-demo.mjs                 # puerto 3737
//   PORT=4210 node scripts/seed-delivery-demo.mjs
//
// Es idempotente: se puede volver a correr sin duplicar el domiciliario.

const BASE = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3737}`;
const ADMIN = {
  email: process.env.ADMIN_EMAIL || 'admin@mymochis.local',
  password: process.env.ADMIN_PASSWORD || 'MymochisDev123!',
};

// Centro de Neiva (el mismo default que usa el panel).
const ZONE = { lat: 2.9273, lng: -75.2898 };
// Direccion del cliente con su punto ya resuelto.
const ADDRESS = 'Calle 10 #5-20, Neiva, Huila';
const ADDRESS_POINT = { lat: 2.9405, lng: -75.2792 };
const COURIER_POINT = { lat: 2.9338, lng: -75.2831 };

async function api(method, path, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  if (!res.ok) {
    throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  }
  return json;
}

// El dia del pedido lo declara el server (PROJECT.md 23): la primera ventana
// orderable de /api/public ya garantiza horario de pickup y cutoff vigente.
// Antes este seed mezclaba fecha UTC (toISOString) con dia de semana local
// (getDay()): en la franja 19:00-00:00 de Colombia el sabado local cae en
// domingo UTC y el POST moria con no_delivery_schedule.
function diaSemanaBackend(fecha) {
  // MISMO calculo que weekdayForDate en src/lib/business-time.js (UTC).
  const [y, m, d] = fecha.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

async function main() {
  console.log(`[seed-delivery] server: ${BASE}`);

  const login = await api('POST', '/api/auth/login', { body: ADMIN });
  const token = login.token;
  console.log(`[seed-delivery] admin: ${ADMIN.email}`);

  // 1) Domicilio inmediato encendido, con centro de zona.
  await api('PUT', '/api/delivery-config', {
    token,
    body: {
      delivery_immediate_enabled: 1,
      delivery_immediate_fee_cents: 3000,
      delivery_immediate_base_fare_cents: 0,
      delivery_immediate_price_per_km_cents: 0,
      delivery_immediate_min_order_cents: 0,
      delivery_immediate_radius_km: 8,
      delivery_zone_center_lat: ZONE.lat,
      delivery_zone_center_lng: ZONE.lng,
      delivery_zone_address: 'Centro de Neiva, Huila',
    },
  });
  console.log('[seed-delivery] domicilio inmediato: ON');

  // 2) El dia del pedido lo declara el server: la primera ventana orderable.
  const publico = await api('GET', '/api/public/');
  const ordenable = (publico.release_windows || []).find((w) => w.orderable === true);
  if (!ordenable) {
    throw new Error('no hay ventanas orderables en /api/public: corre seed-demo.mjs primero');
  }
  const hoy = ordenable.release_date;
  const dow = diaSemanaBackend(hoy);
  console.log(`[seed-delivery] dia del pedido (server): ${hoy} (dow ${dow})`);

  // 3) Horario de reparto para el dia del pedido (el reparto inmediato lo
  //    exige y debe cubrir el mismo dow que valida el backend).
  const horarios = await api('GET', '/api/delivery-schedule', { token });
  const existente = (horarios || []).find((h) => h.day_of_week === dow);
  const cuerpo = {
    day_of_week: dow,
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
  console.log(`[seed-delivery] horario de reparto: dia ${dow} 08:00-20:00`);

  // 4) Ventana de release ABIERTA para el dia elegido (el pedido la necesita).
  const ventanas = publico.release_windows || [];
  let ventana = ventanas.find((w) => w.release_date === hoy);
  if (!ventana) {
    // Se crea con los items del catalogo para que el pedido tenga stock.
    const items = (publico.flavors || []).map((f) => ({ flavor_id: f.id, units_available: 30 }));
    const creada = await api('POST', '/api/release-windows', {
      token,
      body: { release_date: hoy, cutoff_at: `${hoy} 23:00:00`, status: 'open', notes: 'seed demo', items },
    });
    ventana = creada;
    console.log(`[seed-delivery] release_window creada para ${hoy}`);
  } else {
    console.log(`[seed-delivery] release_window ya existe para ${hoy} (${ventana.status})`);
  }

  // 4) La direccion del cliente, precacheada: el pedido inmediato NO vuelve
  //    a geocodificar y asi el seed no depende de Nominatim.
  const { DatabaseSync } = await import('node:sqlite');
  const dbPath = process.env.NEXOMOCHIS_DB_PATH
    || new URL('../data/mymochis-dev.db', import.meta.url).pathname.replace(/^\//, '');
  const db = new DatabaseSync(dbPath);
  db.prepare(
    `INSERT INTO geocoded_addresses (raw_address, lat, lng, display_name, lookup_count)
     VALUES (?, ?, ?, ?, 1)
     ON CONFLICT(raw_address) DO UPDATE SET lat = excluded.lat, lng = excluded.lng`,
  ).run(ADDRESS, ADDRESS_POINT.lat, ADDRESS_POINT.lng, 'Cra 10 #5-20, Neiva, Huila');
  db.close();
  console.log(`[seed-delivery] direccion precacheada: ${ADDRESS}`);

  // 5) El domiciliario: cuenta de portal + perfil con ubicacion.
  const courierEmail = 'domiciliario@dev.local';
  const courierPassword = 'Domiciliario123!';
  const existentes = await api('GET', '/api/couriers', { token });
  let courier = (existentes.couriers || []).find((c) => c.email === courierEmail);
  if (!courier) {
    courier = (await api('POST', '/api/couriers', {
      token,
      body: {
        name: 'Domiciliario Demo',
        phone: '573001112233',
        email: courierEmail,
        password: courierPassword,
        lat: COURIER_POINT.lat,
        lng: COURIER_POINT.lng,
        max_radius_km: 15,
        base_fare_cents: 3500,
        price_per_km_cents: 1600,
      },
    })).courier;
    console.log(`[seed-delivery] domiciliario creado: ${courierEmail}`);
  } else {
    console.log(`[seed-delivery] domiciliario ya existe: ${courierEmail}`);
  }

  // Su ubicacion reportada (lo que ve el mapa de tracking).
  const courierLogin = await api('POST', '/api/courier/login', {
    body: { email: courierEmail, password: courierPassword },
  });
  await api('POST', '/api/courier/location', {
    token: courierLogin.token,
    body: { lat: COURIER_POINT.lat, lng: COURIER_POINT.lng, accuracy: 12 },
  });
  console.log(`[seed-delivery] ubicacion reportada: ${COURIER_POINT.lat}, ${COURIER_POINT.lng}`);

  // 6) El pedido a domicilio: entra por POST /api/orders y se autoasigna.
  const orderId = `SEED-MAP-${Date.now().toString(36)}`;
  const pedido = await api('POST', '/api/orders', {
    body: {
      id: orderId,
      customer_name: 'Cliente Mapa Demo',
      customer_phone: '573009998877',
      pickup_day: hoy,
      items: { 'clasico-fresa': 2 },
      combos: [],
      total: 16000,
      source: 'seed-demo',
      delivery_mode: 'immediate',
      delivery_address: ADDRESS,
      notes: 'Referencia: portón azul, frente a la panadería',
    },
  });
  console.log(`[seed-delivery] pedido ${pedido.id}: dispatch=${pedido.dispatch ? 'asignado a #' + pedido.dispatch.courier_id : 'SIN ASIGNAR'}`);

  console.log('');
  console.log('  datos listos para probar el mapa');
  console.log('  ' + '-'.repeat(52));
  console.log(`  admin      ${BASE}/manage.html      (${ADMIN.email} / ${ADMIN.password})`);
  console.log(`  domiciliario ${BASE}/domiciliario.html (${courierEmail} / ${courierPassword})`);
  console.log(`  pedido     ${orderId}`);
  console.log('  ' + '-'.repeat(52));
}

main().catch((e) => {
  console.error('[seed-delivery] ERROR:', e.message);
  process.exit(1);
});
