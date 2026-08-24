# Cloudflare Worker Deployment

## wrangler.toml (place in repo root)

```toml
name = "bio-link-middle-server"
main = "src/worker.js"
compatibility_date = "2024-01-01"

[vars]
# Non-secret config here

[[kv_namespaces]]
binding = "BIO_LINK_KV"
id = "your_kv_namespace_id"
preview_id = "your_preview_kv_namespace_id"

# Secret (set via: wrangler secret put IG_APP_SECRET)
# IG_APP_SECRET = ""
```

## Deploy

```bash
npm install -g wrangler
wrangler login

# Create KV namespace
wrangler kv:namespace create BIO_LINK_KV
wrangler kv:namespace create BIO_LINK_KV --preview

# Paste the IDs into wrangler.toml above

# Set secrets
wrangler secret put IG_APP_SECRET
wrangler secret put IG_PAGE_TOKEN

# Deploy
wrangler deploy
```

## Custom Domain

```bash
wrangler route add "middle.yourdomain.com/*" bio-link-middle-server
```

## Environment Notes

- KV replication: ~60s global propagation. Cache invalidation after POST/DELETE is eventual.
- Free tier: 100k reads/day, 1k writes/day. Beyond that: $0.50/million reads.
- Image cache: 24h TTL set explicitly; respect `Cache-Control` on the WP plugin side too.
