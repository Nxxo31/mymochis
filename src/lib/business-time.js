export const BUSINESS_TIME_ZONE = 'America/Bogota';
export const BUSINESS_TZ_OFFSET_MINUTES = -300;

function timestampOf(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return Date.now();
}

export function businessClock(now = Date.now()) {
  const timestamp = timestampOf(now);
  const safeTimestamp = Number.isFinite(timestamp) ? timestamp : Date.now();
  const local = new Date(safeTimestamp + BUSINESS_TZ_OFFSET_MINUTES * 60 * 1000);
  return {
    business_date: local.toISOString().slice(0, 10),
    business_tz: BUSINESS_TIME_ZONE,
    day_of_week: local.getUTCDay(),
    minutes_of_day: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

export function businessDate(now = Date.now()) {
  return businessClock(now).business_date;
}

export function weekdayForDate(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!match) return null;
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay();
}

/**
 * Combina una fecha (YYYY-MM-DD) y una hora (HH:MM) en timestamp UTC ajustado al timezone de negocio.
 */
export function combineDateAndTime(dateStr, hhmm) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm, 0)).getTime()
    - BUSINESS_TZ_OFFSET_MINUTES * 60 * 1000;
}

/**
 * Calcula si una fecha de recogida es ordenable según el horario de delivery.
 * @returns {orderable: boolean, cutoffAt: string|null, reason: string|null}
 */
export function pickupCutoffFor(pickup_day, schedule, nowMs = Date.now()) {
  const dow = weekdayForDate(pickup_day);
  const matching = schedule.filter(s =>
    s.day_of_week === dow && (s.mode === 'pickup' || s.mode === 'both') && s.active === 1
  );
  if (matching.length === 0) {
    return { orderable: false, cutoffAt: null, reason: 'no_pickup_schedule' };
  }
  const entry = matching[0];
  const pickupStartMs = combineDateAndTime(pickup_day, entry.start_time);
  const offset = Number(entry.cutoff_offset_hours) || 0;
  const cutoffMs = pickupStartMs - offset * 3600 * 1000;
  return {
    orderable: nowMs <= cutoffMs,
    cutoffAt: new Date(cutoffMs).toISOString(),
    reason: nowMs <= cutoffMs ? null : 'past_cutoff'
  };
}
