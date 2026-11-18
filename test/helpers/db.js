// MyMochis · helper de base de datos para los tests.
//
// Por que existe: los tests abren su PROPIA conexion (node:sqlite) contra la
// misma DB que usa el server en otro proceso. El server aplica WAL y
// busy_timeout en src/db.js, pero esas pragmas son POR CONEXION: la conexion
// del test no las hereda. Sin busy_timeout, un INSERT del test que coincide
// con una escritura del server falla al instante con
// "SQLITE_ERROR: database is locked" (errcode 5).
//
// Eso es exactamente lo que rompia el CI en Linux (el runner es mas lento y
// el server esta escribiendo cuando el test precarga la cache de geocodificacion
// en geocoded_addresses). En local, el proceso del test suele ganar la carrera
// y el fallo no se reproduce.
//
// Uso:
//   openTestDb(path)  -> DatabaseSync con busy_timeout (y WAL) ya aplicados.
//   writeTx(db, fn)   -> escritura dentro de BEGIN IMMEDIATE, con reintento.
import { DatabaseSync } from 'node:sqlite';

/**
 * Abre una conexion a la DB de tests con las mismas pragmas de bloqueo que
 * el server, para que un INSERT propio no choque con una escritura del server.
 *
 * @param {string} path      Ruta del archivo .db
 * @param {{readOnly?: boolean}} [opts]
 * @returns {DatabaseSync}
 */
export function openTestDb(path, opts = {}) {
  const db = new DatabaseSync(path, opts);
  // Espera hasta 10 s a que se libere un lock en vez de fallar de inmediato.
  db.exec('PRAGMA busy_timeout = 10000');
  // WAL es una propiedad del ARCHIVO, no de la conexion: al activarla aqui
  // tambien se fuerza al server si este todavia no la aplico.
  if (!opts.readOnly) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
    } catch {
      // Una DB en modo WAL con otra conexion abierta puede rechazar el cambio;
      // no es fatal: busy_timeout ya cubre el caso real.
    }
  }
  return db;
}

/**
 * Ejecuta una escritura dentro de una transaccion IMMEDIATE, reintentando si
 * el servidor tiene tomado el lock de escritura.
 *
 * BEGIN IMMEDIATE toma el lock de escritura ANTES de leer, de modo que no se
 * puede caer en SQLITE_BUSY_SNAPSHOT (que busy_timeout no puede reintentar:
 * solo se puede reintentar cerrando la transaccion de lectura). Con el lock
 * tomado desde el principio, busy_timeout espera a que el server suelte.
 *
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} fn
 * @returns {T}
 */
export function writeTx(db, fn) {
  const maxAttempts = 20;
  for (let attempt = 1; ; attempt++) {
    try {
      db.exec('BEGIN IMMEDIATE');
    } catch (e) {
      if (!isBusy(e) || attempt >= maxAttempts) throw e;
      sleepSync(50 * attempt);
      continue;
    }
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch { /* la transaccion ya pudo cerrarse */ }
      if (!isBusy(e) || attempt >= maxAttempts) throw e;
      sleepSync(50 * attempt);
    }
  }
}

/** Espera sincronica (no bloquea el event loop de forma inutil). */
function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

/** ¿El error es un lock de SQLite (busy / locked)? */
function isBusy(e) {
  if (!e) return false;
  const code = e.errcode ?? e.code;
  if (code === 5 || code === 'SQLITE_BUSY' || code === 'SQLITE_BUSY_SNAPSHOT') return true;
  return /SQLITE_BUSY|database is locked|database table is locked/i.test(String(e.message || e));
}
