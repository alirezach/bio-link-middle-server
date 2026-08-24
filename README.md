# Bio Link Middle Server

Backend service for the **Bio Link WordPress plugin**. Handles two concerns so the WordPress host never contacts Instagram directly:

1. **Image Proxy** — fetches Instagram post images server-side (bypasses Iran filtering)
2. **Comment → DM Automation** — when an IG user comments a configured keyword on a post, sends them a DM with a note and link

## Two deployment targets

| | Cloudflare Worker | VPS (Node.js) |
|---|---|---|
| Cost | Free (100k req/day) | ~$5-10/mo |
| Stack | Workers + KV | Node 18+ + Redis + Nginx |
| Deploy | `wrangler deploy` | `git pull && systemctl restart bio-link` |
| Best for | Small-medium sites | High volume / full control |

Both implement the **same REST contract** — the WP plugin just switches the base URL.

## Quick links

- [`docs/api-spec.md`](docs/api-spec.md) — full REST contract (read this first)
- [`src/worker.js`](src/worker.js) — Cloudflare Worker source
- [`deploy/cloudflare-worker/`](deploy/cloudflare-worker/) — CF deploy guide
- [`deploy/vps/`](deploy/vps/) — VPS setup (systemd, nginx, env vars)

## Security model

- Every request from the WP plugin includes `X-BioLink-Site` + `X-BioLink-Key` headers
- Middle-server validates before serving (KV lookup)
- IG webhook verifies `X-Hub-Signature-256`
- Rate limited per-site
- Image responses cached 24h; no Instagram tokens exposed to WordPress

## Status

🚧 Active development — developer lane build complete. Ready for builder (WP plugin) integration.
