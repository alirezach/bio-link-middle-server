# 🚀 Cloudflare Worker Deployment Guide

Complete step-by-step guide to deploy Bio Link Middle Server on Cloudflare Worker.

**Time:** ~10 minutes  
**Cost:** Free (100,000 requests/day)

---

## Prerequisites

- A [Cloudflare](https://dash.cloudflare.com/sign-up) account (free)
- A domain managed by Cloudflare (optional, for custom URL)
- [Node.js](https://nodejs.org/) 18+ installed locally
- Terminal / command line access

---

## Step 1: Install Wrangler CLI

Wrangler is Cloudflare's official CLI for deploying Workers.

```bash
npm install -g wrangler
```

Verify installation:

```bash
wrangler --version
# Should print something like: wrangler 4.x.x
```

---

## Step 2: Login to Cloudflare

```bash
wrangler login
```

This opens a browser window. Authorize Wrangler with your Cloudflare account.

If you're on a headless server (no browser):

```bash
wrangler login --browser=false
# or use an API token:
wrangler auth login --api-token YOUR_API_TOKEN
```

---

## Step 3: Clone the Repository

```bash
git clone https://github.com/alirezach/bio-link-middle-server.git
cd bio-link-middle-server
```

---

## Step 4: Configure wrangler.toml

Open `wrangler.toml` in your editor:

```toml
name = "bio-link-middle-server"
main = "src/worker.js"
compatibility_date = "2024-01-01"
compatibility_flags = ["nodejs_compat"]

[vars]
# Non-secret config here

[[kv_namespaces]]
binding = "BIO_LINK_KV"
id = "REPLACE_WITH_YOUR_KV_ID"
preview_id = "REPLACE_WITH_YOUR_PREVIEW_KV_ID"
```

> **Important:** Do NOT add a `[site]` section. This is a pure Worker, not Cloudflare Pages.

---

## Step 5: Create KV Namespace

KV (Key-Value) storage is used for caching images and storing automation triggers.

```bash
wrangler kv:namespace create BIO_LINK_KV
```

Output looks like:

```
🌀 Creating namespace with title "bio-link-middle-server_BIO_LINK_KV"
✨ Success!
Add the following to your configuration file in your kv_namespaces array:
{ binding = "BIO_LINK_KV", id = "abc123def456", preview_id = "789ghi012jkl" }
```

**Copy the `id`** and paste it into `wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "BIO_LINK_KV"
id = "abc123def456"          # ← paste your production ID here
preview_id = "789ghi012jkl"  # ← paste your preview ID here
```

---

## Step 6: Set Secrets (Optional)

If you're using DM automation, set your Instagram secrets:

```bash
wrangler secret put IG_APP_SECRET
# Paste your Instagram App Secret when prompted

wrangler secret put IG_PAGE_TOKEN
# Paste your Instagram Page Access Token when prompted
```

> You can skip this step if you're only using the image proxy.

---

## Step 7: Deploy

```bash
wrangler deploy
```

Output looks like:

```
⛅️ wrangler 4.x.x
────────────────────
Total Upload: 15.69 KiB / gzip: 5.23 KiB
Uploaded bio-link-middle-server (2.34s)
Published bio-link-middle-server (3.12s)
  https://bio-link-middle-server.YOUR_SUBDOMAIN.workers.dev
  Current Deployment ID: abc123-def456
```

**Your Worker is now live!** 🎉

The URL is: `https://bio-link-middle-server.YOUR_SUBDOMAIN.workers.dev`

---

## Step 8: Test the Deployment

### Health Check

```bash
curl https://bio-link-middle-server.YOUR_SUBDOMAIN.workers.dev/api/v1/health
```

Expected response:

```json
{"ok":true,"version":"1.0.0"}
```

### Image Proxy Test

```bash
curl "https://bio-link-middle-server.YOUR_SUBDOMAIN.workers.dev/api/v1/image?url=https://www.instagram.com/p/CwvFqnHtoKs/" -o test.jpg
```

If successful, `test.jpg` will be a valid image file.

---

## Step 9: Connect WordPress Plugin

1. Go to your WordPress admin → **Bio Link** → **Settings**
2. Paste the Worker URL in **Middle Server URL**:
   ```
   https://bio-link-middle-server.YOUR_SUBDOMAIN.workers.dev
   ```
3. Generate an API key (any random string, e.g. `my-secret-key-123`)
4. Paste it in **API Key**
5. Save settings

---

## Step 10: Custom Domain (Optional)

To use your own domain (e.g. `middle.yourdomain.com`):

### Option A: Via Wrangler

```bash
wrangler route add "middle.yourdomain.com/*" bio-link-middle-server
```

### Option B: Via Cloudflare Dashboard

1. Go to [Cloudflare Dashboard](https://dash.cloudflare.com) → **Workers & Pages**
2. Click on `bio-link-middle-server`
3. Go to **Settings** → **Triggers** → **Custom Domains**
4. Add your domain: `middle.yourdomain.com`
5. Follow the instructions to add a CNAME record

### Option C: Via Cloudflare for SaaS (if using Cloudflare for SaaS)

1. Go to your Cloudflare for SaaS zone
2. Add a custom hostname: `middle.yourdomain.com`
3. Point it to: `bio-link-middle-server.YOUR_SUBDOMAIN.workers.dev`

---

## Updating the Worker

After making changes:

```bash
wrangler deploy
```

Your changes will be live in ~30 seconds globally.

---

## Monitoring & Logs

### View Logs in Real-Time

```bash
wrangler tail
```

### View in Dashboard

1. Go to [Cloudflare Dashboard](https://dash.cloudflare.com) → **Workers & Pages**
2. Click on `bio-link-middle-server`
3. Go to **Logs** to see real-time and historical logs

---

## Troubleshooting

### Error: "Could not detect a directory containing static files"

**Cause:** `wrangler.toml` has a `[site]` section or is missing `main`.

**Fix:** Make sure `wrangler.toml` has `main = "src/worker.js"` and NO `[site]` section.

### Error: "KV namespace not found"

**Cause:** KV ID is wrong or namespace doesn't exist.

**Fix:** Run `wrangler kv:namespace list` to see your namespaces. Copy the correct ID.

### Error: "Module not found" or "Cannot resolve module"

**Cause:** Missing `compatibility_flags = ["nodejs_compat"]`.

**Fix:** Add `compatibility_flags = ["nodejs_compat"]` to `wrangler.toml`.

### Images not loading

**Cause:** Instagram is blocking the request.

**Fix:** 
- Check `wrangler tail` for errors
- Make sure the Instagram post is public
- Try the oEmbed fallback (built into the Worker)

### Rate limiting (429 errors)

**Cause:** Too many requests from one site.

**Fix:** The Worker has built-in rate limiting. If you're hitting it, consider upgrading to Cloudflare Workers Paid ($5/mo for unlimited).

---

## Free Tier Limits

| Resource | Limit |
|---|---|
| Requests | 100,000/day |
| KV Reads | 100,000/day |
| KV Writes | 1,000/day |
| KV Storage | 1 GB |
| Worker CPU time | 30 seconds per request |
| Worker memory | 128 MB |

For most small-to-medium sites, the free tier is plenty.

---

## Paid Tier (if needed)

If you exceed free limits:

```bash
wrangler deploy --compatibility-flag=increase_upload_limit
```

Or upgrade in Cloudflare Dashboard → Workers & Pages → Plans → Workers Paid ($5/mo).

---

## Need Help?

- [Cloudflare Workers Docs](https://developers.cloudflare.com/workers/)
- [Wrangler CLI Docs](https://developers.cloudflare.com/workers/wrangler/)
- [KV Docs](https://developers.cloudflare.com/kv/)
- [Open an issue](https://github.com/alirezach/bio-link-middle-server/issues)
