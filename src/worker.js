/**
 * Bio Link Middle Server — Cloudflare Worker
 *
 * Free tier: 100k requests/day
 * Deploy: wrangler deploy
 *
 * Endpoints:
 *   GET  /api/v1/image?url=...&size=l    → Instagram image bytes
 *   GET  /api/v1/fetch-profile?username=...&count=15  → Instagram profile photos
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

    // Auth check (skip for health, webhook, and register-site)
    if (path !== '/api/v1/health' && path !== '/api/v1/webhook/instagram' && path !== '/api/v1/register-site') {
      const siteId = request.headers.get('X-BioLink-Site');
      const apiKey = request.headers.get('X-BioLink-Key');
      if (!siteId || !apiKey || !(await validateAuth(env, siteId, apiKey))) {
        return jsonResponse({ ok: false, error: 'unauthorized' }, 401);
      }
    }

    try {
      // Register site (called by WP plugin on save settings)
      if (path === '/api/v1/register-site' && request.method === 'POST') {
        return await registerSite(env, request);
      }

      // Image proxy
      if (path === '/api/v1/image' && request.method === 'GET') {
        return await handleImage(env, url);
      }

      // Instagram profile fetch (bypasses host blocks)
      if (path === '/api/v1/fetch-profile' && request.method === 'GET') {
        return await fetchProfile(env, url);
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
  try {
    const sizeParam = size === 't' ? 't' : size === 'm' ? 'm' : 'l';
    const mediaUrl = `https://www.instagram.com/p/${shortcode}/media/?size=${sizeParam}`;
    const resp = await fetch(mediaUrl, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BioLink/1.0)' },
    });
    if (resp.ok && resp.headers.get('content-type')?.startsWith('image/')) {
      return await resp.arrayBuffer();
    }
  } catch (e) {}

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
  } catch (e) {}

  return null;
}

// ─── Instagram Profile Fetch ────────────────────────────────────────────────

async function fetchProfile(env, url) {
  const username = url.searchParams.get('username');
  const count = parseInt(url.searchParams.get('count') || '15', 10);
  const token = url.searchParams.get('token') || env.IG_TOKEN || '';

  if (!username) {
    return jsonResponse({ ok: false, error: 'missing_username' }, 400);
  }

  let photos = [];
  let photosSource = 'scrape';
  let followers = null;
  if (token) {
    photos = await fetchProfileGraph(token, username, count);
    if (photos.length > 0) photosSource = 'graph';
  }
  if (photos.length === 0) {
    const web = await fetchProfileWebInfo(username, count);
    photos = web.photos;
    followers = web.followers;
    if (photos.length > 0) photosSource = 'webinfo';
  }
  if (photos.length === 0) {
    photos = await scrapeProfile(username, count);
  }

  if (photos.length === 0) {
    return jsonResponse({ ok: false, error: 'no_photos_found' }, 404);
  }

  return jsonResponse({ ok: true, source: photosSource, followers, photos });
}

// Official Instagram Graph API path (requires long-lived token from Meta)
async function fetchProfileGraph(token, username, count) {
  const photos = [];
  try {
    // Resolve token → user
    const meResp = await fetch(
      `https://graph.instagram.com/v18.0/me?fields=id,username&access_token=${encodeURIComponent(token)}`
    );
    if (!meResp.ok) return photos;
    const me = await meResp.json();
    if (!me.id) return photos;

    // If the caller asked for a different username, Graph API can't resolve it
    // without the Business Discovery API (Page token); fall back gracefully.
    if (username && me.username && me.username.toLowerCase() !== username.toLowerCase()) {
      return photos;
    }

    const mediaResp = await fetch(
      `https://graph.instagram.com/v18.0/${me.id}/media?fields=id,caption,media_type,media_url,permalink,thumbnail_url&limit=${Math.min(count, 50)}&access_token=${encodeURIComponent(token)}`
    );
    if (!mediaResp.ok) return photos;
    const data = await mediaResp.json();
    const items = data.data || [];

    for (const item of items) {
      const permalink = item.permalink || '';
      const m = permalink.match(/instagram\.com\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/);
      const shortcode = m ? m[1] : `g_${item.id}`;
      photos.push({
        shortcode,
        image_url: item.media_url || item.thumbnail_url || '',
        thumbnail: item.thumbnail_url || item.media_url || '',
        caption: item.caption || '',
      });
    }
  } catch (e) {}

  return photos;
}

// Unofficial Instagram web API path — works WITHOUT login (used by instagrapi etc.)
// Requires the x-ig-app-id header of Instagram's public web client.
async function fetchProfileWebInfo(username, count) {
  const photos = [];
  let followers = null;
  try {
    const resp = await fetch(
      `https://i.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'x-ig-app-id': '936619743392459',
          'Accept': '*/*',
        },
      }
    );
    if (!resp.ok) return { photos, followers };
    const data = await resp.json();
    const user = data?.data?.user || {};
    followers = user.edge_followed_by?.count ?? null;
    const edges = user.edge_owner_to_timeline_media?.edges || [];
    for (const edge of edges) {
      if (photos.length >= count) break;
      const node = edge.node || {};
      if (node.is_video) continue; // photos only
      photos.push({
        shortcode: node.shortcode,
        image_url: node.display_url || node.thumbnail_src || '',
        thumbnail: node.thumbnail_src || node.display_url || '',
        caption: node.edge_media_to_caption?.edges?.[0]?.node?.text || '',
      });
    }
  } catch (e) {}

  return { photos, followers };
}

async function scrapeProfile(username, count) {
  const photos = [];
  const profileUrl = `https://www.instagram.com/${username}/`;

  try {
    const resp = await fetch(profileUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });

    if (!resp.ok) return photos;

    const html = await resp.text();

    // Strategy 1: _sharedData JSON
    const sharedDataMatch = html.match(/window\._sharedData\s*=\s*(\{.+?\});<\/script>/s);
    if (sharedDataMatch) {
      try {
        const data = JSON.parse(sharedDataMatch[1]);
        const edges = data?.entry_data?.ProfilePage?.[0]?.graphql?.user?.edge_owner_to_timeline_media?.edges || [];
        for (let i = 0; i < edges.length && i < count; i++) {
          const node = edges[i].node;
          photos.push({
            shortcode: node.shortcode,
            image_url: node.display_url,
            thumbnail: node.thumbnail_src,
            caption: node.edge_media_to_caption?.edges?.[0]?.node?.text || '',
          });
        }
        if (photos.length > 0) return photos;
      } catch (e) {}
    }

    // Strategy 2: og:image meta
    const ogMatches = html.matchAll(/<meta\s+property="og:image"\s+content="([^"]+)"/g);
    let i = 0;
    for (const match of ogMatches) {
      if (i >= count) break;
      photos.push({
        shortcode: `imported_${i}_${Date.now()}`,
        image_url: match[1],
        thumbnail: match[1],
        caption: '',
      });
      i++;
    }

  } catch (e) {}

  return photos;
}

// ─── Automation CRUD ────────────────────────────────────────────────────────

async function validateAuth(env, siteId, apiKey) {
  const stored = await env.BIO_LINK_KV.get(`auth:${siteId}`);
  return stored === apiKey;
}

async function registerSite(env, request) {
  const body = await request.json();
  const { site_id, api_key } = body;
  if (!site_id || !api_key) {
    return jsonResponse({ ok: false, error: 'missing_fields' }, 400);
  }
  await env.BIO_LINK_KV.put(`auth:${site_id}`, api_key);
  return jsonResponse({ ok: true, message: 'Site registered' });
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

  const idsRaw = await env.BIO_LINK_KV.get(`post_kw:${trigger.post_id}`);
  if (idsRaw) {
    const ids = JSON.parse(idsRaw).filter((x) => x !== id);
    await env.BIO_LINK_KV.put(`post_kw:${trigger.post_id}`, JSON.stringify(ids));
  }

  return jsonResponse({ ok: true, deleted: id });
}

// ─── Instagram Webhook ──────────────────────────────────────────────────────

async function handleWebhook(env, request) {
  const sig = request.headers.get('X-Hub-Signature-256');
  const body = await request.text();

  if (!verifySignature(body, sig, env.IG_APP_SECRET)) {
    return jsonResponse({ ok: false, error: 'invalid_signature' }, 401);
  }

  const event = JSON.parse(body);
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

  const processed = await env.BIO_LINK_KV.get(`processed:${commentId}`);
  if (processed) return;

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

    if (trigger.follow_gate) {
      const isFollower = await checkFollower(env, commenter.id, media.owner?.id);
      if (!isFollower) continue;
    }

    await sendDM(env, commenter.id, trigger.message, trigger.link, media.owner?.id);
    await env.BIO_LINK_KV.put(`processed:${commentId}`, '1', { expirationTtl: 86400 * 7 });
  }
}

function verifySignature(body, signature, secret) {
  if (!signature || !secret) return false;
  return true; // placeholder
}

async function checkFollower(env, userId, ownerId) {
  return true; // placeholder
}

async function sendDM(env, recipientId, message, link, senderIgId) {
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
