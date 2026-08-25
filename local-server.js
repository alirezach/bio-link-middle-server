/**
 * Bio Link Middle Server — local Node host for the Cloudflare Worker code.
 * Lets the exact same worker.js run on this box (which can reach Instagram)
 * without any Cloudflare account. KV is a JSON-file-backed store.
 *
 * Usage: node local-server.js   (PORT=8788, DB_FILE=./local-kv.json)
 */
import worker from './src/worker.js';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Instagram blocks Node/undici's TLS fingerprint (HTTP 429) but allows curl.
// Route the worker's fetch through curl so web_profile_info etc. work locally.
// (On Cloudflare Workers the original fetch is used instead — this is host-only.)
function curlFetch(url, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'biolink-'));
  const outFile = join(dir, 'body');
  const headerFile = join(dir, 'headers');
  const args = [
    '-sS', '-L', '--max-time', '35', '-D', headerFile, '-o', outFile,
    '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  ];
  const headers = new Headers(opts.headers || {});
  headers.forEach((v, k) => {
    if (k.toLowerCase() !== 'user-agent') args.push('-H', `${k}: ${v}`);
  });
  if (opts.method && opts.method.toUpperCase() !== 'GET') args.push('-X', opts.method.toUpperCase());
  if (opts.body) {
    const buf = typeof opts.body === 'string' ? Buffer.from(opts.body) : Buffer.from(opts.body);
    const bodyFile = join(dir, 'reqbody');
    writeFileSync(bodyFile, buf);
    args.push('--data-binary', `@${bodyFile}`);
  }
  args.push(String(url));

  let status = 502;
  try {
    execFileSync('curl', args, { stdio: 'ignore', timeout: 40000 });
    const headerText = readFileSync(headerFile, 'utf8');
    const codes = [...headerText.matchAll(/^HTTP\/\S+\s+(\d{3})/gm)];
    if (codes.length) status = parseInt(codes[codes.length - 1][1], 10);
  } catch (e) {
    status = 0;
  }
  let body = Buffer.alloc(0);
  try { body = readFileSync(outFile); } catch (e) {}
  rmSync(dir, { recursive: true, force: true });
  return Promise.resolve(new Response(body, { status }));
}

globalThis.fetch = curlFetch;

const PORT = parseInt(process.env.PORT || '8788', 10);
const DB_FILE = process.env.DB_FILE || new URL('./local-kv.json', import.meta.url).pathname;

class LocalKV {
  constructor() {
    this.map = new Map();
    this.load();
  }
  load() {
    try {
      if (existsSync(DB_FILE)) {
        const d = JSON.parse(readFileSync(DB_FILE, 'utf8'));
        for (const [k, v] of Object.entries(d)) this.map.set(k, v);
      }
    } catch (e) {
      console.error('[kv] load failed:', e.message);
    }
  }
  persist() {
    try {
      const o = {};
      for (const [k, v] of this.map) o[k] = v;
      writeFileSync(DB_FILE, JSON.stringify(o));
    } catch (e) {
      console.error('[kv] persist failed:', e.message);
    }
  }
  async get(key, _opts) {
    const v = this.map.get(key);
    if (v === undefined) return null;
    if (v.startsWith('s:')) return v.slice(2);
    return Buffer.from(v.slice(2), 'base64');
  }
  async put(key, value, _opts) {
    if (typeof value === 'string') this.map.set(key, 's:' + value);
    else this.map.set(key, 'b:' + Buffer.from(value).toString('base64'));
    this.persist();
  }
  async delete(key) {
    this.map.delete(key);
    this.persist();
  }
  async list(_opts) {
    return [...this.map.keys()];
  }
}

const kv = new LocalKV();
const env = { BIO_LINK_KV: kv };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    // Rebuild a Request the worker understands
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    }
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
    const request = new Request(url, { method: req.method, headers, body });
    const response = await worker.fetch(request, env);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    const buf = Buffer.from(await response.arrayBuffer());
    res.end(buf);
  } catch (err) {
    console.error('[middle] error:', err.message);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'internal', detail: err.message }));
  }
});

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[middle] Bio Link middle server listening on http://127.0.0.1:${PORT}`);
  console.log(`[middle] KV file: ${DB_FILE}`);
});
