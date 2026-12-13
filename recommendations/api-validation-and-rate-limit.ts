import { NextRequest, NextResponse } from "next/server";
import { z, ZodSchema } from "zod";
import Redis from "ioredis";
import crypto from "crypto";

const redis = new Redis(process.env.REDIS_URL || "redis://127.0.0.1:6379");

// Example strict schema for `/api/contact`
export const ContactInquirySchema = z
  .object({
    fullName: z.string().trim().min(2).max(100),
    email: z.string().trim().email().max(254),
    company: z.string().trim().max(120).optional(),
    message: z.string().trim().min(10).max(2000),
  })
  .strict(); // Rejects unexpected properties

interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}

/**
 * RFC 7807 Problem Details response helper (prevents stack-trace leakage)
 */
function problemResponse(
  status: number,
  title: string,
  detail: string,
  requestId: string,
  extra?: Record<string, unknown>
) {
  return NextResponse.json(
    {
      type: `https://cynbit.in/errors/${status}`,
      title,
      status,
      detail,
      requestId,
      ...extra,
    },
    {
      status,
      headers: {
        "Content-Type": "application/problem+json",
        "X-Request-Id": requestId,
      },
    }
  );
}

/**
 * Redis Sliding-Window Rate Limiter using Sorted Sets (ZSET)
 */
async function checkRateLimit(
  identifier: string,
  { windowMs, maxRequests, keyPrefix }: RateLimitOptions
): Promise<{ allowed: boolean; remaining: number }> {
  const key = `${keyPrefix}:${identifier}`;
  const now = Date.now();
  const windowStart = now - windowMs;

  const pipeline = redis.pipeline();
  pipeline.zremrangebyscore(key, 0, windowStart);
  pipeline.zadd(key, now, `${now}-${crypto.randomUUID()}`);
  pipeline.zcard(key);
  pipeline.pexpire(key, windowMs);

  const results = await pipeline.exec();
  const currentCount = (results?.[2]?.[1] as number) ?? 0;

  return {
    allowed: currentCount <= maxRequests,
    remaining: Math.max(0, maxRequests - currentCount),
  };
}

/**
 * Higher-order API route handler enforcing:
 * 1. Sliding-window rate limiting
 * 2. Idempotency-Key deduplication (24h TTL)
 * 3. Strict Zod payload validation
 * 4. Sanitized RFC 7807 error handling
 */
export function withSecureApiHandler<T>(
  schema: ZodSchema<T>,
  rateLimit: RateLimitOptions,
  handler: (payload: T, req: NextRequest, requestId: string) => Promise<NextResponse>
) {
  return async (req: NextRequest): Promise<NextResponse> => {
    const requestId = crypto.randomUUID();
    const clientIp =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";

    try {
      // 1. Sliding-Window Rate Limit
      const { allowed, remaining } = await checkRateLimit(clientIp, rateLimit);
      if (!allowed) {
        return problemResponse(
          429,
          "Too Many Requests",
          "Rate limit exceeded. Please wait before retrying.",
          requestId
        );
      }

      // 2. Idempotency-Key Check (prevents duplicate submissions on retries)
      const idempotencyKey = req.headers.get("idempotency-key");
      if (idempotencyKey) {
        if (!/^[a-f0-9-]{16,64}$/i.test(idempotencyKey)) {
          return problemResponse(
            400,
            "Invalid Idempotency-Key",
            "Idempotency-Key must be a valid 16-64 character alphanumeric/UUID string.",
            requestId
          );
        }

        const cached = await redis.get(`idem:${rateLimit.keyPrefix}:${idempotencyKey}`);
        if (cached) {
          const parsed = JSON.parse(cached);
          return NextResponse.json(parsed.body, {
            status: parsed.status,
            headers: {
              "X-Idempotency-Replayed": "true",
              "X-Request-Id": requestId,
            },
          });
        }
      }

      // 3. Strict Schema Validation
      const rawBody = await req.json();
      const validation = schema.safeParse(rawBody);
      if (!validation.success) {
        return problemResponse(
          422,
          "Validation Failed",
          "One or more fields failed validation.",
          requestId,
          { errors: validation.error.flatten().fieldErrors }
        );
      }

      // 4. Execute Core Business Logic
      const response = await handler(validation.data, req, requestId);
      response.headers.set("X-RateLimit-Remaining", String(remaining));
      response.headers.set("X-Request-Id", requestId);

      // Persist idempotent response for 24 hours on 2xx success
      if (idempotencyKey && response.status >= 200 && response.status < 300) {
        const clonedBody = await response.clone().json().catch(() => null);
        if (clonedBody) {
          await redis.set(
            `idem:${rateLimit.keyPrefix}:${idempotencyKey}`,
            JSON.stringify({ status: response.status, body: clonedBody }),
            "EX",
            86400
          );
        }
      }

      return response;
    } catch (err) {
      // Log full error internally with requestId; never expose internals to client
      console.error({ requestId, err }, "Unhandled API error");
      return problemResponse(
        500,
        "Internal Server Error",
        "An unexpected error occurred. Reference the requestId if contacting support.",
        requestId
      );
    }
  };
}
