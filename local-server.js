/**
 * Bio Link Middle Server — local Node host for the Cloudflare Worker code.
 * Lets the exact same worker.js run on this box (which can reach Instagram)
 * without any Cloudflare account. KV is a JSON-file-backed store.
 *
 * Usage: node local-server.js   (PORT=8788, DB_FILE=./local-kv.json)
 */
import worker from './src/worker.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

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
