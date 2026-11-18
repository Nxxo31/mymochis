// Dev server de TODAS las paginas actuales del proyecto, en un solo comando.
//
// Que resuelve:
//  1. El server HTTP real (server.js) en un puerto propio, con DB de
//     desarrollo propia para no tocar data/mymochis.db.
//  2. Un build fresco de las islas web/ (landing) antes de servir, para que
//     public/build/ no quede con bundles viejos.
//  3. Imprime una tabla con la URL de cada pagina actual.
//
// Uso:
//   node scripts/dev-all.mjs                 # puerto 3737
//   PORT=4000 node scripts/dev-all.mjs
//   DEV_SEED=1 node scripts/dev-all.mjs      # siembra el catalogo de demo
//
// Paginas servidas (todas en public/, servidas por express.static):
//   /                    landing
//   /tienda.html         tienda
//   /domiciliario.html   domiciliario
//   /manage.html         dashboard admin
//   /cocina.html         cocina
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = Number(process.env.PORT || 3737);
const DB_PATH = process.env.NEXOMOCHIS_DB_PATH || join(ROOT, 'data', 'mymochis-dev.db');

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@mymochis.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'MymochisDev123!';

const PAGES = [
  ['landing', '/'],
  ['domiciliario', '/domiciliario.html'],
  ['dashboard admin', '/manage.html'],
  ['seguimiento', '/seguimiento.html'],
];

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32', ...opts });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} -> ${code}`))));
    p.on('error', reject);
  });
}

async function waitForHealth(port, timeoutMs = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

// 1) Build fresco de las islas web (si el codigo web cambio).
if (process.env.DEV_NO_BUILD !== '1') {
  console.log('[dev-all] construyendo las islas web/ ...');
  await run('node', ['scripts/build-web.mjs']);
}

// 2) DB de desarrollo propia (no se toca data/mymochis.db).
const tmpUploads = mkdtempSync(join(tmpdir(), 'mymochis-dev-'));
const env = {
  ...process.env,
  PORT: String(PORT),
  NODE_ENV: process.env.NODE_ENV || 'development',
  NEXOMOCHIS_DB_PATH: DB_PATH,
  NEXOMOCHIS_UPLOAD_DIR: join(tmpUploads, 'uploads'),
  NEXOMOCHIS_JWT_SECRET: process.env.NEXOMOCHIS_JWT_SECRET || 'dev-secret-dev-secret-dev-secret-01',
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  NEXOMOCHIS_CORS: `http://localhost:${PORT}`,
  MYMOCHIS_NO_WORKERS: process.env.MYMOCHIS_NO_WORKERS || '1',
};

console.log('[dev-all] arrancando el server...');
const server = spawn('node', ['server.js'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env,
});

if (!(await waitForHealth(PORT))) {
  console.error('[dev-all] el server no respondio /api/health a tiempo');
}

// 3) Semilla opcional del catalogo de demo.
const wantsSeed = process.env.DEV_SEED === '1' || process.argv.includes('--seed');
if (wantsSeed) {
  console.log('[dev-all] sembrando el catalogo de demo ...');
  await run('node', ['scripts/seed-demo.mjs'], { env });
}

const base = `http://localhost:${PORT}`;
console.log('');
console.log('  mymochis · dev server');
console.log('  ' + '-'.repeat(46));
for (const [name, path] of PAGES) {
  console.log(`  ${name.padEnd(16)} ${base}${path}`);
}
console.log(`  ${'API health'.padEnd(16)} ${base}/api/health`);
console.log('  ' + '-'.repeat(46));
console.log(`  admin: ${ADMIN_EMAIL} / ${ADMIN_PASSWORD}`);
console.log(`  db:    ${DB_PATH}`);
console.log('');

const shutdown = () => {
  console.log('\n[dev-all] cerrando...');
  server.kill();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.on('exit', (code) => process.exit(code ?? 0));
