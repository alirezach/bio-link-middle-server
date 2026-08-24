# Bio Link Middle Server — VPS Variant (Node.js)

Drop-in replacement for the Cloudflare Worker. Runs on any VPS with Node.js 18+.

## Quick Start

```bash
git clone <repo> bio-link-middle-server
cd bio-link-middle-server
cp .env.example .env
# Edit .env with your credentials
npm install
npm start
```

## Environment Variables

```bash
# Server
PORT=3000

# Instagram (for DM automation)
IG_APP_ID=your_app_id
IG_APP_SECRET=your_app_secret
IG_PAGE_TOKEN=your_long_lived_page_token
IG_BUSINESS_ACCOUNT_ID=your_ig_business_id

# Security
API_KEY_SALT=random_32_char_string

# Redis (for caching + idempotency)
REDIS_URL=redis://localhost:6379

# Optional: S3-compatible storage for image caching instead of local disk
S3_BUCKET=
S3_ENDPOINT=
S3_ACCESS_KEY=
S3_SECRET_KEY=
```

## API Endpoints

Same REST contract as the Cloudflare Worker. See `docs/api-spec.md`.

## Instagram DM Setup

1. Create a Facebook App with **Instagram Graph API** + **Instagram Messaging** permissions
2. Generate a long-lived Page Access Token
3. Connect your Instagram Business/Creator account to your Facebook Page
4. Subscribe to the `comments` webhook field

## Image Proxy Strategy

The VPS variant uses a multi-tier fetch strategy:

1. **Instagram oEmbed** (`api.instagram.com/oembed`) — public, no auth, gives thumbnail
2. **Public media redirect** (`/p/{shortcode}/media/?size=l`) — redirects to CDN
3. **Embed page scrape** — last resort, parses `og:image` meta tag

All responses cached in Redis with 24h TTL.

## Systemd Service

```ini
# /etc/systemd/system/bio-link.service
[Unit]
Description=Bio Link Middle Server
After=network.target redis.service

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/bio-link-middle-server
ExecStart=/usr/bin/node src/vps-server.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

## Nginx Reverse Server

```nginx
server {
    listen 443 ssl http2;
    server_name middle.yourdomain.com;

    ssl_certificate /etc/letsencrypt/live/middle.yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/middle.yourdomain.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## Rate Limiting

Uses `express-rate-limit` with Redis store:
- Image proxy: 100 req/min per site
- Automation: 30 req/min per site
- Webhook: 1000 req/min

## Monitoring

Health check: `GET /api/v1/health`

Prometheus metrics (optional): `GET /metrics`

## Cost Estimate

| Resource | Free Tier | Paid |
|---|---|---|
| Cloudflare Worker | 100k req/day | $5/mo unlimited |
| VPS (1GB RAM) | — | ~$5-10/mo |
| Redis | Cloudflare KV free | Redis Cloud free tier |
| Bandwidth | 100GB free (CF) | ~$0.05/GB |
