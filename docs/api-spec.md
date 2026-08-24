# Bio Link Middle Server — API Spec

REST contract between the WordPress "Bio Link" plugin and the middle-server service.
The middle-server runs either as a **Cloudflare Worker** (free tier) or on a **generic VPS** (Node.js).

---

## 1. Image Proxy

WordPress host must NEVER contact Instagram directly (filtered in Iran). All image requests go through the middle-server.

### `GET /api/v1/image`

Fetch the first image of an Instagram post, server-side. Returns raw image bytes.

| Param | Type | Required | Description |
|---|---|---|---|
| `url` | string | yes* | Full Instagram post URL, e.g. `https://www.instagram.com/p/ABC123/` |
| `post_id` | string | yes* | Instagram post shortcode (alternative to `url`) |
| `size` | string | no | `t` (thumbnail 150px), `m` (medium 320px), `l` (large 640px/1080px). Default: `l` |

*One of `url` or `post_id` is required.

**Success (200):** Raw image bytes with appropriate `Content-Type` (image/jpeg or image/png).  
**Errors:**
- `400` — missing/invalid params
- `404` — post not found or no image
- `429` — rate limit hit (implement exponential backoff on WP side)
- `502` — upstream Instagram fetch failed

**Caching:** Responses cached by the middle-server for 24h (Cloudflare KV / VPS Redis). Cache key = post_id + size.

**Example:**
```
GET /api/v1/image?url=https://www.instagram.com/p/CwvFqnHtoKs/&size=l
→ 200 image/jpeg (binary)
```

---

## 2. DM Automation

### `POST /api/v1/automation/keyword`

Register or update a keyword trigger. Called by the WordPress plugin when the user saves a post's keyword config.

| Body field | Type | Required | Description |
|---|---|---|---|
| `post_id` | string | yes | Instagram post shortcode |
| `keyword` | string | yes | Case-insensitive trigger word (e.g. "راهنما", "guide") |
| `message` | string | yes | DM text to send (max 1000 chars) |
| `link` | string | no | URL appended to the DM |
| `follow_gate` | boolean | no | If true, only DM after the commenter follows the account. Default: false |
| `active` | boolean | no | Enable/disable this trigger. Default: true |

**Success (200):**
```json
{"ok": true, "id": "kw_abc123", "post_id": "CwvFqnHtoKs", "keyword": "راهنما"}
```

### `GET /api/v1/automation/keyword?post_id=XXX`

List all keyword triggers for a post.

### `DELETE /api/v1/automation/keyword/:id`

Remove a keyword trigger.

### `POST /api/v1/webhook/instagram` (internal)

Instagram Graph API webhook endpoint. Instagram calls this when a new comment is posted on a tracked media item. The service:

1. Receives the comment event from Instagram
2. Looks up the post_id → keyword triggers
3. Checks if comment text matches any keyword (case-insensitive, trimmed)
4. If `follow_gate` is true: checks if commenter follows the account
5. Sends DM via Instagram Graph API: `{message}\n{link}`
6. Logs the action, marks comment as processed (idempotency)

**Security:** Verify `X-Hub-Signature-256` against `IG_APP_SECRET`.

---

## 3. Health & Config

### `GET /api/v1/health`

```json
{"ok": true, "version": "1.0.0", "uptime_s": 3600}
```

### `GET /api/v1/config`

Returns current service config (rate limits, supported sizes, etc.) for the WP plugin to adapt.

---

## WordPress Plugin → Middle Server Contract

The WP plugin stores the middle-server base URL in its options. All requests include:

```
X-BioLink-Site: <site_id>          // identifies the WP installation
X-BioLink-Key: <api_key>           // per-site API key for the middle-server
```

The middle-server validates these headers before serving.

---

## Rate Limits

| Endpoint | Limit |
|---|---|
| `/api/v1/image` | 100 requests/min per site |
| `/api/v1/automation/*` | 30 requests/min per site |
| `/api/v1/webhook/instagram` | 1000 requests/min (Instagram burst) |

Return `429` with `Retry-After` header when exceeded.
