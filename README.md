# Cynbit Technologies (`cynbit.in`) — Backend & Security Technical Audit

**Target:** `https://www.cynbit.in`  
**Assessment:** Phase 2 — Backend Developer Intern Technical Audit  
**Methodology:** 100% Passive Observation (HTTP Header Analysis, Network Waterfall Inspection, Public Asset Review)

---

## Executive Summary

`cynbit.in` operates on a self-hosted **Ubuntu + Nginx (`1.24.0`)** reverse proxy fronting a **Next.js App Router** application utilizing Static Site Generation (SSG) / Incremental Static Regeneration (ISR) and React Server Components (RSC). 

While the application successfully leverages Next.js edge/server caching (`x-nextjs-cache: HIT`), passive network inspection reveals concrete opportunities to harden the reverse proxy against reconnaissance and client-side attacks, reduce initial page-load fan-out, and enforce defense-in-depth across public ingestion endpoints (`/contact`, `/careers`, `/bitelevate`) and multi-tenant sub-platforms (such as the BitElevate Intern Portal).

---

## Repository Structure

```text
.
├── README.md                              # Executive summary, stack breakdown & compliance statement
├── SECURITY_AND_PERFORMANCE_FINDINGS.md   # Categorized audit findings, severity matrix & deep dives
└── recommendations/
    ├── nginx-hardening.conf               # Edge security headers, server token suppression & rate limiting
    ├── next.config.ts                     # Next.js security headers, poweredByHeader & staleTimes config
    └── api-validation-and-rate-limit.ts   # Zod validation, Redis sliding-window rate limit & idempotency
```

---

## Architectural Breakdown (Observed Stack)

| Layer | Observed Signal | Architectural Interpretation |
| :--- | :--- | :--- |
| **OS & Edge Proxy** | `server: nginx/1.24.0 (Ubuntu)`, `connection: keep-alive` | Self-hosted Ubuntu Linux server running Nginx `1.24.0` as the TLS-terminating reverse proxy. |
| **App Framework** | `x-powered-by: Next.js`, `vary: rsc, next-router-state-tree, ...` | Next.js App Router serving hybrid Server Components (`?_rsc=...`) and prerendered HTML. |
| **Caching Layer** | `cache-control: s-maxage=31536000`, `x-nextjs-cache: HIT`, `x-nextjs-prerender: 1` (×2), `x-nextjs-stale-time: 300`, `etag: "no8cf2yrxq272s"` | Dual-layer caching: long-lived shared cache (`1 year`) paired with a 5-minute client router stale window (`300s`). |
| **Telemetry** | `collect?v=2&tid=G-LK6COWCWX0&gtm=...` (`204 No Content`) | Client-side Google Tag Manager / GA4 analytics pipeline. |

### Observable Payload & Caching Behavior
* **RSC Payload Fan-Out:** Initial homepage load triggered **47 requests** (**3.1 MB** total resources, **5.79 s** finish time), including **12 concurrent Next.js App Router RSC prefetch requests** (`?_rsc=SCJVgjZa56qhWaZb`) for `/team`, `/careers`, `/impact`, `/services`, `/products`, `/case-studies`, `/bitelevate`, `/paths`, `/diaries`, `/blog`, `/contact`, and `/ai-agents-business-operations`, each taking **~249–269 ms**.
* **Cache Isolation (`Vary`):** The `vary` header (`rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch`) ensures shared caches do not serve raw RSC flight payloads to full-document browser requests, preventing cache-poisoning/rendering mismatches.
* **Dual-Layer Freshness:** `s-maxage=31536000` instructs CDNs/proxies to cache aggressively, while `x-nextjs-stale-time: 300` governs the client-side Router Cache. Without explicit `stale-while-revalidate` directives or on-demand `revalidateTag()`/`revalidatePath()` webhooks, content updates risk serving stale responses until a full rebuild.

---

## Compliance & Ethics Statement

All evidence in this audit was gathered strictly through **passive, non-intrusive observation** using standard browser developer tools (Chrome DevTools Network Panel) on publicly accessible pages of `https://www.cynbit.in`. 

* **No** active exploitation, vulnerability scanning, fuzzing, or brute-forcing was performed.
* **No** load testing, stress testing, or automated scraping was executed.
* **No** unauthorized endpoints, private portals, or internal APIs were accessed.
