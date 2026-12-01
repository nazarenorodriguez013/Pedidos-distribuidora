// Servidor de Pedidos Distribuidora: sirve la app y la API (/api/p/*). Postgres si hay DATABASE_URL, si no archivo local.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const pedidos = require('./api/pedidos.js');

const E = process.env;
if (!E.APP_PASS) { E.APP_PASS = require('crypto').randomBytes(9).toString('base64url'); console.log('APP_PASS no está definida: clave temporal del administrador =', E.APP_PASS, '(definí APP_USER y APP_PASS en Railway)'); }
const SECRET = E.AUTH_SECRET || require('crypto').createHash('sha256').update('pedidos|' + E.APP_PASS + '|' + (E.DATABASE_URL || '')).digest('hex');
const DB_URL0 = E.DATABASE_URL || E.DATABASE_PRIVATE_URL || E.DATABASE_PUBLIC_URL ||
  (E.PGHOST && E.PGUSER && E.PGPASSWORD ? `postgres://${encodeURIComponent(E.PGUSER)}:${encodeURIComponent(E.PGPASSWORD)}@${E.PGHOST}:${E.PGPORT || 5432}/${E.PGDATABASE || 'railway'}` : null);
const DB_URL = DB_URL0 && !DB_URL0.includes('${{') ? DB_URL0 : null;   // referencia de Railway sin resolver
if (DB_URL0 && !DB_URL) console.error('DATABASE_URL no se resolvió: usar "Add Reference" a la base de Railway');
console.log(DB_URL ? 'Base de datos: configurada' : 'Base de datos: NO configurada (se guarda en data/pedidos.json)');
const pool = DB_URL ? new Pool({
  connectionString: DB_URL,
  ssl: /railway\.internal|localhost|127\.0\.0\.1/.test(DB_URL) ? false : { rejectUnauthorized: false },
}) : null;

const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.js': 'text/javascript; charset=utf-8' };
const FILES = ['index.html', 'manifest.json', 'sw.js', 'logo.png', 'logo-grande.png', 'logo-marca.png', 'icon-192.png', 'icon-512.png', 'icon-maskable.png', 'apple-touch-icon.png', 'zxing.min.js'];   // zxing: lector de códigos de barras con la cámara (el mismo que usa Quiosquito)

const send = (res, code, obj) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
function body(req, limit = 1e6) {
  return new Promise(ok => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > limit) req.destroy(); });
    req.on('end', () => { try { ok(JSON.parse(raw || '{}')); } catch { ok({}); } });
  });
}

// cabeceras de seguridad (OWASP A05): CSP, sin iframes, sin sniffing, HTTPS forzado
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://cdnjs.cloudflare.com; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
// versión de lo publicado: la app la compara con la que cargó para avisar cuando hay una nueva
const VERSION = (E.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 7) || String(Date.now());
http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  if (url.startsWith('/api/')) { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-App-Version', VERSION); }   // la app compara esta versión con la que cargó y avisa si hay una nueva
  try {
    if (url === '/api/version') return send(res, 200, { v: VERSION });
    if (url.startsWith('/api/p/')) return await pedidos(req, res, url, body, send, pool, SECRET);
    const name = url === '/' ? 'index.html' : url.slice(1);
    if (!FILES.includes(name)) { res.statusCode = 404; return res.end('No encontrado'); }
    res.setHeader('content-type', TYPES[path.extname(name)]);
    if (name === 'sw.js' || name === 'index.html') res.setHeader('cache-control', 'no-cache');
    if (name === 'index.html') return res.end((await fs.promises.readFile(path.join(__dirname, name), 'utf8')).replace('__VERSION__', VERSION));
    fs.createReadStream(path.join(__dirname, name)).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Error interno' });
  }
}).listen(E.PORT || 3000);
const revVenc = () => pedidos.revisarVencimientos(pool).catch(e => console.error('Vencimientos:', e.message));
setTimeout(revVenc, 20000);   // al arrancar: si hoy ya pasaron las 9 y todavía no se revisó
(function programarVenc() {   // y después una sola vez por día, a las 9:00 de Argentina (12:00 UTC): sin revisar cada pocos minutos
  const n = new Date(), t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 12, 0, 30);
  setTimeout(() => { revVenc(); programarVenc(); }, (t > n.getTime() ? t : t + 864e5) - n.getTime());
})();
