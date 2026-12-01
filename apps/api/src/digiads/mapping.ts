import { createHmac, timingSafeEqual } from "crypto";
import type { MemberRole, Plan } from "@ecomdash/database";

/** Claim `ent` of a Digiads ID access token / item of GET /v1/entitlements (Digiads ID integration.md §2). */
export interface Entitlement {
  subject: string;
  product: string;
  plan: string | null;
  status: "free" | "trialing" | "active" | "past_due" | "none" | string;
  features: string[];
  until: number | null;
}

/** Workspace role in Digiads ID → EcomDash organisation role. `billing` only pays, so it reads like a member. */
export function mapOrgRole(role: string | undefined | null): MemberRole {
  if (role === "owner") return "OWNER";
  if (role === "admin") return "ADMIN";
  return "MEMBER";
}

/** Digiads ID plan → EcomDash plan (decides the shop limit). No usable entitlement → STARTER. */
export function mapPlan(ent: Pick<Entitlement, "plan" | "status"> | null | undefined, planMap: string): Plan {
  if (!ent?.plan || ent.status === "none" || ent.status === "expired") return "STARTER";
  for (const pair of planMap.split(",")) {
    const [id, plan] = pair.split(":").map((x) => x.trim());
    if (id === ent.plan && (plan === "STARTER" || plan === "PRO" || plan === "ENTERPRISE")) return plan;
  }
  return "STARTER";
}

/** Accepts the claim, a bare object, `{ entitlements: [...] }` or an array; returns the one for `product`. */
export function pickEntitlement(raw: unknown, product: string): Entitlement | null {
  const list: unknown[] = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { entitlements?: unknown[] }).entitlements) ? (raw as { entitlements: unknown[] }).entitlements : raw ? [raw] : [];
  for (const x of list) {
    if (!x || typeof x !== "object") continue;
    const e = x as Record<string, unknown>;
    if (e.product && e.product !== product) continue;
    return {
      subject: String(e.subject ?? ""),
      product: String(e.product ?? product),
      plan: e.plan == null ? null : String(e.plan),
      status: String(e.status ?? "none"),
      features: Array.isArray(e.features) ? e.features.map(String) : [],
      until: typeof e.until === "number" ? e.until : null,
    };
  }
  return null;
}

/**
 * Standard Webhooks signature (Digiads ID integration.md §6): HMAC-SHA256 over "{id}.{timestamp}.{body}" with the
 * base64 key after `whsec_`; header may carry several "v1,<sig>" separated by spaces; at most 5 minutes clock skew.
 */
export function verifyWebhookSignature(secret: string, id: string | undefined, ts: string | undefined, sigHeader: string | undefined, body: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!secret || !id || !ts || !sigHeader) return false;
  const t = Number(ts);
  if (!Number.isFinite(t) || Math.abs(nowSec - t) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = Buffer.from(`v1,${createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64")}`);
  return sigHeader.split(" ").some((s) => {
    const b = Buffer.from(s);
    return b.length === expected.length && timingSafeEqual(b, expected);
  });
}

/** Sign like Digiads ID does — used by tests and the mock. */
export function signWebhook(secret: string, id: string, ts: string, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64")}`;
}
