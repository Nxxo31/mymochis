// MyMochis · helpers de fecha para fixtures de test.
//
// El server valida TODA fecha de negocio en America/Bogota (UTC-5) via
// src/lib/business-time.js (businessClock). Los fixtures NO deben usar
// new Date().toISOString() (fecha UTC) ni new Date().getDay() (dia de semana
// local): los dos relojes divergen despues de las 19:00 Colombia y la suite
// falla de noche con no_delivery_schedule / past_cutoff sin que exista un bug
// de aplicacion. Regla: fecha y dia de semana SIEMPRE desde el mismo reloj
// de negocio, y el dia de semana derivado del STRING de la fecha.
import { businessClock } from '../../src/lib/business-time.js';

/**
 * Fecha de negocio YYYY-MM-DD desplazada offsetDays dias (0 = hoy de negocio).
 * @param {number} offsetDays dias a sumar (negativo = pasado)
 * @param {number} fromMs timestamp base (default: ahora)
 */
export function fechaNegocio(offsetDays = 0, fromMs = Date.now()) {
  return businessClock(fromMs + offsetDays * 86400000).business_date;
}

/**
 * Dia de semana (0=domingo .. 6=sabado) de una fecha YYYY-MM-DD.
 * Misma convencion que weekdayForDate() del server.
 * @param {string} iso fecha YYYY-MM-DD
 */
export function diaSemanaFecha(iso) {
  return new Date(`${iso}T12:00:00Z`).getUTCDay();
}

/**
 * Primera fecha de negocio >= offsetDays cuyo dia de semana sea laborable
 * (Lun-Sab). El horario de recogida del negocio no cubre domingos
 * (schedule Lun-Sab), asi que un fixture que pida para domingo recibe
 * no_pickup_schedule sin que haya bug de aplicacion.
 * @param {number} offsetDays minimo de dias hacia adelante (default 2)
 */
export function fechaNegocioLaboral(offsetDays = 2) {
  for (let i = offsetDays; i <= offsetDays + 7; i++) {
    const f = fechaNegocio(i);
    const dow = diaSemanaFecha(f);
    if (dow >= 1 && dow <= 6) return f;
  }
  throw new Error(`no hay dia laborable desde +${offsetDays} dias`);
}
