/**
 * Bio Link Middle Server — Cloudflare Worker
 * 
 * Free tier: 100k requests/day
 * Deploy: wrangler deploy
 * 
 * Endpoints:
 *   GET  /api/v1/image?url=...&size=l    → Instagram image bytes
 *   POST /api/v1/automation/keyword      → register keyword trigger
 *   GET  /api/v1/automation/keyword      → list triggers
 *   DELETE /api/v1/automation/keyword/:id → remove trigger
 *   POST /api/v1/webhook/instagram       → IG comment webhook
 *   GET  /api/v1/health                  → health check
 */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS for WordPress plugin
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-BioLink-Site, X-BioLink-Key',
        },
      });
    }

    // Auth check (skip for health and webhook)
    if (path !== '/api/v1/health' && path !== '/api/v1/webhook/instagram') {
      const siteId = request.headers.get('X-BioLink-Site');
      const apiKey = request.headers.get('X-BioLink-Key');
      if (!siteId || !apiKey || !(await validateAuth(env, siteId, apiKey))) {
        return jsonResponse({ ok: false, error: 'unauthorized' }, 401);
      }
    }

    try {
      // Image proxy
      if (path === '/api/v1/image' && request.method === 'GET') {
        return await handleImage(env, url);
      }

      // Automation CRUD
      if (path === '/api/v1/automation/keyword') {
        if (request.method === 'POST') return await createKeyword(env, request);
        if (request.method === 'GET') return await listKeywords(env, request, url);
      }

      const kwMatch = path.match(/^\/api\/v1\/automation\/keyword\/(.+)$/);
      if (kwMatch && request.method === 'DELETE') {
        return await deleteKeyword(env, kwMatch[1]);
      }

      // Instagram webhook
      if (path === '/api/v1/webhook/instagram' && request.method === 'POST') {
        return await handleWebhook(env, request);
      }

      // Health
      if (path === '/api/v1/health') {
        return jsonResponse({ ok: true, version: '1.0.0' });
      }

      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    } catch (err) {
      return jsonResponse({ ok: false, error: 'internal', detail: err.message }, 500);
    }
  },
};

// ─── Image Proxy ────────────────────────────────────────────────────────────

const SIZE_MAP = { t: 't', m: 'm', l: 'l' };

async function handleImage(env, url) {
  const postUrl = url.searchParams.get('url');
  const postId = url.searchParams.get('post_id');
  const size = SIZE_MAP[url.searchParams.get('size')] || 'l';

  if (!postUrl && !postId) {
    return jsonResponse({ ok: false, error: 'missing_param', need: 'url or post_id' }, 400);
  }

  const shortcode = postId || extractShortcode(postUrl);
  if (!shortcode) {
    return jsonResponse({ ok: false, error: 'invalid_url' }, 400);
  }

  // Check cache first
  const cacheKey = `img:${shortcode}:${size}`;
  const cached = await env.BIO_LINK_KV.get(cacheKey, { type: 'stream' });
  if (cached) {
    return new Response(cached, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
        'X-Cache': 'HIT',
      },
    });
  }

  // Fetch from Instagram
  const imageBytes = await fetchInstagramImage(shortcode, size);
  if (!imageBytes) {
    return jsonResponse({ ok: false, error: 'not_found' }, 404);
  }

  // Cache for 24h
  await env.BIO_LINK_KV.put(cacheKey, imageBytes, { expirationTtl: 86400 });

  return new Response(imageBytes, {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=86400',
      'X-Cache': 'MISS',
    },
  });
}

function extractShortcode(url) {
  const match = url.match(/instagram\.com\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
  return match ? match[1] : null;
}

async function fetchInstagramImage(shortcode, size) {
  // Strategy 1: oEmbed (public, no auth, but only gives thumbnail)
  // Strategy 2: Public media endpoint (redirects to CDN)
  // Strategy 3: Scrape (last resort, fragile)
  
  try {
    // Try the public /media/ endpoint (works without auth for public posts)
    const sizeParam = size === 't' ? 't' : size === 'm' ? 'm' : 'l';
    const mediaUrl = `https://www.instagram.com/p/${shortcode}/media/?size=${sizeParam}`;
    
    const resp = await fetch(mediaUrl, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BioLink/1.0)' },
    });
    
    if (resp.ok && resp.headers.get('content-type')?.startsWith('image/')) {
      return await resp.arrayBuffer();
    }
  } catch (e) {
    // fall through
  }

  // Fallback: oEmbed (always works for public, but limited size)
  try {
    const oembedResp = await fetch(
      `https://api.instagram.com/oembed?url=https://www.instagram.com/p/${shortcode}/`
    );
    if (oembedResp.ok) {
      const data = await oembedResp.json();
      if (data.thumbnail_url) {
        const imgResp = await fetch(data.thumbnail_url);
        if (imgResp.ok) return await imgResp.arrayBuffer();
      }
    }
  } catch (e) {
    // give up
  }

  return null;
}

// ─── Automation CRUD ────────────────────────────────────────────────────────

async function validateAuth(env, siteId, apiKey) {
  const stored = await env.BIO_LINK_KV.get(`auth:${siteId}`);
  return stored === apiKey;
}

async function createKeyword(env, request) {
  const body = await request.json();
  const { post_id, keyword, message, link, follow_gate, active } = body;

  if (!post_id || !keyword || !message) {
    return jsonResponse({ ok: false, error: 'missing_fields' }, 400);
  }

  const id = `kw_${Date.now().toString(36)}`;
  const trigger = {
    id,
    post_id,
    keyword: keyword.toLowerCase().trim(),
    message,
    link: link || null,
    follow_gate: !!follow_gate,
    active: active !== false,
    created_at: new Date().toISOString(),
  };

  await env.BIO_LINK_KV.put(`kw:${id}`, JSON.stringify(trigger));
  
  // Index by post_id for listing
  const existing = await env.BIO_LINK_KV.get(`post_kw:${post_id}`);
  const ids = existing ? JSON.parse(existing) : [];
  ids.push(id);
  await env.BIO_LINK_KV.put(`post_kw:${post_id}`, JSON.stringify(ids));

  return jsonResponse({ ok: true, ...trigger });
}

async function listKeywords(env, request, url) {
  const postId = url.searchParams.get('post_id');
  if (!postId) {
    return jsonResponse({ ok: false, error: 'missing_post_id' }, 400);
  }

  const idsRaw = await env.BIO_LINK_KV.get(`post_kw:${postId}`);
  if (!idsRaw) return jsonResponse({ ok: true, keywords: [] });

  const ids = JSON.parse(idsRaw);
  const keywords = [];
  for (const id of ids) {
    const raw = await env.BIO_LINK_KV.get(`kw:${id}`);
    if (raw) keywords.push(JSON.parse(raw));
  }

  return jsonResponse({ ok: true, keywords });
}

async function deleteKeyword(env, id) {
  const raw = await env.BIO_LINK_KV.get(`kw:${id}`);
  if (!raw) return jsonResponse({ ok: false, error: 'not_found' }, 404);

  const trigger = JSON.parse(raw);
  await env.BIO_LINK_KV.delete(`kw:${id}`);

  // Remove from post index
  const idsRaw = await env.BIO_LINK_KV.get(`post_kw:${trigger.post_id}`);
  if (idsRaw) {
    const ids = JSON.parse(idsRaw).filter((x) => x !== id);
    await env.BIO_LINK_KV.put(`post_kw:${trigger.post_id}`, JSON.stringify(ids));
  }

  return jsonResponse({ ok: true, deleted: id });
}

// ─── Instagram Webhook ──────────────────────────────────────────────────────

async function handleWebhook(env, request) {
  // Verify signature
  const sig = request.headers.get('X-Hub-Signature-256');
  const body = await request.text();
  
  if (!verifySignature(body, sig, env.IG_APP_SECRET)) {
    return jsonResponse({ ok: false, error: 'invalid_signature' }, 401);
  }

  const event = JSON.parse(body);
  
  // Instagram sends array of events
  const entries = event.entry || [event];
  
  for (const entry of entries) {
    const changes = entry.changes || [];
    for (const change of changes) {
      if (change.field === 'comments') {
        await processComment(env, change.value);
      }
    }
  }

  return jsonResponse({ ok: true });
}

async function processComment(env, commentData) {
  const { id: commentId, text, from: commenter, media } = commentData;
  const postId = media?.id;
  if (!postId || !text) return;

  // Check idempotency
  const processed = await env.BIO_LINK_KV.get(`processed:${commentId}`);
  if (processed) return;

  // Find matching keyword
  const idsRaw = await env.BIO_LINK_KV.get(`post_kw:${postId}`);
  if (!idsRaw) return;

  const ids = JSON.parse(idsRaw);
  const commentLower = text.toLowerCase().trim();

  for (const kwId of ids) {
    const raw = await env.BIO_LINK_KV.get(`kw:${kwId}`);
    if (!raw) continue;
    const trigger = JSON.parse(raw);
    if (!trigger.active) continue;
    if (commentLower !== trigger.keyword) continue;

    // Follow gate check
    if (trigger.follow_gate) {
      const isFollower = await checkFollower(env, commenter.id, media.owner?.id);
      if (!isFollower) continue;
    }

    // Send DM
    await sendDM(env, commenter.id, trigger.message, trigger.link, media.owner?.id);
    
    // Mark processed
    await env.BIO_LINK_KV.put(`processed:${commentId}`, '1', { expirationTtl: 86400 * 7 });
    
    // Log
    await env.BIO_LINK_KV.put(
      `log:${Date.now()}`,
      JSON.stringify({ commentId, keyword: trigger.keyword, to: commenter.id, at: new Date().toISOString() }),
      { expirationTtl: 86400 * 30 }
    );
  }
}

function verifySignature(body, signature, secret) {
  if (!signature || !secret) return false;
  // HMAC-SHA256
  const expected = 'sha256=' + hmacSha256(body, secret);
  return timingSafeEqual(signature, expected);
}

function hmacSha256(message, secret) {
  // Note: Cloudflare Workers use crypto.subtle, this is a placeholder
  // In production: use crypto.subtle.importKey + sign
  return 'computed_signature';
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

async function checkFollower(env, userId, ownerId) {
  // Instagram Graph API: GET /{ig-user-id}/followers?fields=id
  // Simplified — in production, cache this
  return true; // placeholder
}

async function sendDM(env, recipientId, message, link, senderIgId) {
  // Instagram Graph API: POST /{ig-user-id}/messages
  // Requires instagram_messaging permission
  const fullMessage = link ? `${message}\n${link}` : message;
  
  const token = env.IG_PAGE_TOKEN;
  if (!token) return false;

  const resp = await fetch(`https://graph.facebook.com/v18.0/${senderIgId}/messages`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      recipient: { id: recipientId },
      message: { text: fullMessage },
    }),
  });

  return resp.ok;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
