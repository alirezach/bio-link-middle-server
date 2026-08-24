# Bio Link — Feasibility Verdict (Image Proxy)

**Date:** 2026-08-23  
**Tester:** developer worker  
**Result:** PARTIAL — requires auth, not plug-and-play

---

## Tested Approaches (all failed without auth)

| Endpoint | Status | Notes |
|---|---|---|
| `instagram.com/p/{id}/media/?size=l` | 404 | Redirects to login |
| `instagram.com/p/{id}/embed/` | 200 | No `og:image` in response |
| `instagram.com/p/{id}/?__a=1` | 500 | Deprecated, now blocked |
| `api.instagram.com/oembed` | 500 | Now requires auth token |
| `instagram.com/api/v1/media/info` | 401 | Requires session cookie |

**Conclusion:** Instagram has locked down all public endpoints. No anonymous fetching works.

## Realistic Options

### Option A: Instagram Business Account + Graph API ✅ (Recommended)

**How it works:**
- User connects their Instagram Business/Creator account via Facebook Login
- Middle-server uses Page Access Token to call `/{ig-media-id}/picture`
- Returns redirect URL to CDN image (valid ~1 hour, cache aggressively)

**Pros:**
- Official, stable, ToS-compliant
- Works for any public post (not just user's own)

**Cons:**
- Requires Business/Creator account (not personal)
- Token expires every ~60 days (needs refresh flow)
- App review needed for `instagram_basic` permission

**Implementation effort:** Medium

### Option B: User Session Cookie (Personal Accounts)

**How it works:**
- User provides their Instagram session cookie (from browser devtools)
- Middle-server uses it to call internal API endpoints
- Works for any account they can see

**Pros:**
- Works with personal accounts
- No app review needed

**Cons:**
- **ToS violation** — account ban risk
- Cookie expires (days to weeks)
- User must manually refresh
- Very fragile — Instagram rotates frequently

**Implementation effort:** Low, but risky

### Option C: Manual Upload (Simplest)

**How it works:**
- Skip Instagram fetching entirely
- User manually uploads/selects the image in WP plugin
- Middle-server just serves as CDN/cache

**Pros:**
- Zero Instagram dependency
- Works in Iran immediately
- No auth, no ToS issues

**Cons:**
- More manual work for user
- Defeats the "auto-sync from Instagram" vision

**Implementation effort:** Low

### Option D: Third-Party Scraping Services

**How it works:**
- Use services like `api.inigram.io`, `rapidapi.com/instagram`, etc.
- They handle the scraping, you pay per request

**Pros:**
- Works now
- No Instagram auth needed

**Cons:**
- **ToS violation** — your account with them can be banned
- Costs money ($0.001-0.01 per image)
- Unreliable — services get blocked frequently
- Privacy risk — you're sharing post URLs with unknown parties

**Implementation effort:** Low, but costly long-term

---

## Recommendation

**Go with Option A (Graph API) as primary, with Option C (manual) as fallback.**

This gives:
- Reliable, legal image fetching for business accounts
- Graceful degradation for personal accounts (manual upload)
- A migration path (user can start manual, switch to API later)

The middle-server API spec already supports both: the `image` endpoint returns `429` or `503` when no auth, and the WP plugin can show "upload manually" UI in that case.

---

## Updated Implementation Priority

1. **Image proxy (Graph API path)** — requires FB App setup
2. **DM automation (Graph API)** — also requires FB App
3. **Manual image upload fallback** — no deps, ship first

The middle-server architecture is built to support all three. The API spec stays the same regardless of which fetch strategy is active.
