# Security, Architecture & Performance Findings

## Findings Overview

| ID | Category | Finding | Severity | Primary Fix |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-01** | Security & Info Disclosure | Missing core HTTP security headers (`HSTS`, `CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) | **High** | Enforce strict headers at Nginx edge & `next.config.ts` |
| **SEC-02** | Security & Info Disclosure | Stack fingerprinting via `server: nginx/1.24.0 (Ubuntu)` and `x-powered-by: Next.js` | **Low** | Set `server_tokens off;` and `poweredByHeader: false` |
| **API-01** | API & Public Forms | Public ingestion endpoints (`/contact`, `/careers`, `/bitelevate`) vulnerable to spam, malformed payloads & duplicate writes | **Medium** | Zod strict validation, Redis sliding-window rate limit & `Idempotency-Key` |
| **PERF-01** | Performance & Caching | 12 concurrent RSC prefetches on homepage (~249–269 ms each) contributing to 47 requests / 3.1 MB / 5.79 s load | **Medium** | Selective `prefetch={false}` on secondary nav links & asset compression |
| **PERF-02** | Performance & Caching | Aggressive `s-maxage=31536000` without `stale-while-revalidate` and duplicated `x-nextjs-prerender: 1` header | **Low** | Pair ISR with `stale-while-revalidate` & deduplicate proxy headers |
| **ARCH-01** | Auth, Multi-Tenancy & Errors | Hardening sub-platforms (e.g., BitElevate Intern Portal) against IDOR, session hijacking & stack-trace leaks | **High** (Proactive) | Short-lived JWTs + `HttpOnly`/`SameSite=Strict` cookies, PostgreSQL RLS, RFC 7807 errors |

---

## 1. Security & Information Disclosure

### Observed Evidence
* `server: nginx/1.24.0 (Ubuntu)`
* `x-powered-by: Next.js`
* **Missing headers:** `Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`.

### Risk Analysis
1. **Version Fingerprinting:** Exposing exact Nginx (`1.24.0`), OS (`Ubuntu`), and framework (`Next.js`) versions lowers reconnaissance cost for automated scanners targeting version-specific CVEs.
2. **Clickjacking & MIME Sniffing:** Absence of `X-Frame-Options: DENY` (or CSP `frame-ancestors 'none'`) permits UI redressing/clickjacking. Missing `X-Content-Type-Options: nosniff` allows browsers to MIME-sniff uploaded or proxied content into executable scripts.
3. **XSS & Transport Downgrade:** Without `Strict-Transport-Security` (HSTS), first-time visitors are susceptible to SSL-stripping on hostile networks. Without a `Content-Security-Policy` (CSP), any future XSS injection can exfiltrate data or load unauthorized third-party scripts (even alongside legitimate GTM/GA4 tags like `G-LK6COWCWX0`).

### Remediation
* Suppress `server_tokens` in Nginx and set `poweredByHeader: false` in `next.config.ts`.
* Inject security headers at the Nginx reverse-proxy layer so static assets, error pages, and Next.js routes are uniformly protected (see `recommendations/nginx-hardening.conf`).

---

## 2. API Behavior, Input Validation & Public Forms

### Context
Public-facing routes such as `/contact`, `/careers`, and `/bitelevate` accept unauthenticated user input (inquiries, applications, and enrollment flows). Without strict backend guardrails, these endpoints are prime targets for automated spam, oversized JSON payloads, and duplicate database writes caused by client retries or double-clicks.

### Remediation Strategy
1. **Strict Schema Validation:** Reject unknown fields (`.strict()`), enforce maximum string lengths, and sanitize inputs at the API boundary using **Zod** before touching the database or email/CRM queues.
2. **Edge + Application Rate Limiting:**
   * **Edge (Nginx):** Cap request body size (`client_max_body_size 1m`) and apply IP-based `limit_req_zone` to absorb volumetric bursts before they hit Node.js.
   * **Application (Redis):** Implement a sliding-window rate limiter keyed by IP + route for granular abuse protection.
3. **Idempotency Enforcement:** Require an `Idempotency-Key` header (UUIDv4) on mutating `POST` requests. Cache the serialized response in Redis for 24 hours so network retries return the original result without creating duplicate leads or applications.

*(Reference implementation: `recommendations/api-validation-and-rate-limit.ts`)*

---

## 3. Performance & Caching Architecture

### Observed Evidence
* **Homepage Waterfall:** 47 total requests, 3.1 MB transferred, 5.79 s finish time.
* **RSC Prefetch Storm:** 12 concurrent `?_rsc=SCJVgjZa56qhWaZb` requests fired immediately on homepage load (`/team`, `/careers`, `/impact`, `/services`, `/products`, `/case-studies`, `/bitelevate`, `/paths`, `/diaries`, `/blog`, `/contact`, `/ai-agents-business-operations`), each taking **~249–269 ms**.
* **Headers:** `cache-control: s-maxage=31536000`, `x-nextjs-stale-time: 300`, and duplicated `x-nextjs-prerender: 1`.

### Analysis & Improvements
1. **Throttle RSC Prefetch Fan-Out:** By default, Next.js `<Link>` components prefetch every route visible in the viewport (including header/footer navigation). Firing 12 concurrent RSC requests competes with critical hero assets for browser connection slots and bandwidth on mobile/high-latency networks.
   * *Fix:* Set `prefetch={false}` on low-priority footer/secondary links so Next.js only prefetches on hover/intent, reserving initial bandwidth for above-the-fold content.
2. **Balanced ISR & Cache Invalidation:** `s-maxage=31536000` is ideal for immutable hashed assets (`/_next/static/*`), but for HTML/RSC pages it should be paired with `stale-while-revalidate` and programmatic on-demand invalidation (`revalidatePath` / `revalidateTag`) triggered by CMS or database webhooks.
3. **Header Deduplication:** The duplicated `x-nextjs-prerender: 1` header indicates an upstream proxy or middleware appending headers already set by Next.js. Audit Nginx `proxy_hide_header` / `add_header` directives to eliminate redundant response bytes.

---

## 4. Authentication, Multi-Tenancy & Error Handling

### Context
As Cynbit scales multi-user platforms—such as the **BitElevate** remote internship portal (which provisions individual repositories, sprint workbenches, and verifiable certificates)—backend isolation and predictable error contracts become critical.

### Architectural Recommendations
1. **Session & Token Hygiene:**
   * Issue short-lived Access JWTs (**15 minutes**) paired with opaque, rotating Refresh Tokens stored in `HttpOnly`, `Secure`, `SameSite=Strict` cookies.
   * Store refresh token hashes in PostgreSQL/Redis with family-based reuse detection to immediately revoke compromised sessions.
2. **Database-Level Multi-Tenancy (PostgreSQL RLS):**
   * Enforce **Row-Level Security (RLS)** on tenant/intern-scoped tables (`submissions`, `sprint_tasks`, `certificates`) so even a missing `WHERE user_id = $1` clause in application code cannot leak cross-tenant data (preventing IDOR).
   * Bind the authenticated user ID per transaction via `SET LOCAL app.current_user_id = '...'`.
3. **Standardized Error Envelopes (RFC 7807):**
   * Never return raw database errors, Prisma/ORM internals, or Node.js stack traces to clients.
   * Return consistent `application/problem+json` payloads containing `type`, `title`, `status`, `detail` (user-safe), and a `requestId` correlated to structured server-side logs (Pino/OpenTelemetry).
