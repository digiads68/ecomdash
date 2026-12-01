import { prisma } from "@ecomdash/database";

export const slugify = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "org";

export async function uniqueSlug(name: string) {
  const base = slugify(name);
  for (let i = 0; ; i++) {
    const slug = i ? `${base}-${i + 1}` : base;
    if (!(await prisma.organization.findUnique({ where: { slug } }))) return slug;
  }
}

/** Shops an organisation may link, by plan (plan comes from the Digiads ID entitlement, 12 §6). */
export const PLAN_LIMITS: Record<string, number | null> = { STARTER: 1, PRO: 5, ENTERPRISE: null };

export function planDto(o: { plan: string; entPlan: string | null; entStatus: string | null; entUntil: Date | null }) {
  return { plan: o.plan as "STARTER" | "PRO" | "ENTERPRISE", entPlan: o.entPlan, entStatus: o.entStatus, until: o.entUntil?.toISOString() ?? null, maxShops: PLAN_LIMITS[o.plan] ?? null };
}

/** Trial subscription and starter alert rules for a new client organisation. */
export async function initOrganization(orgId: string, notifyEmail?: string | null) {
  await prisma.subscription.upsert({
    where: { organizationId: orgId },
    update: {},
    create: { organizationId: orgId, plan: "PRO", status: "TRIALING", currentPeriodEnd: new Date(Date.now() + 14 * 86_400_000) },
  });
  if (await prisma.alertRule.count({ where: { organizationId: orgId } })) return;
  const actions = { actions: notifyEmail ? [{ type: "email", to: notifyEmail }] : [] };
  await prisma.alertRule.createMany({
    data: [
      { organizationId: orgId, name: "Quảng cáo đang lỗ", conditions: { conditions: [{ metric: "real_roas_below_breakeven", operator: "gte", threshold: 1, window: "7d" }], logic: "AND" }, actions },
      { organizationId: orgId, name: "Tỉ lệ huỷ tăng", conditions: { conditions: [{ metric: "cancel_rate", operator: "gt", threshold: 0.08, window: "7d" }], logic: "AND" }, actions },
      { organizationId: orgId, name: "Biên lãi ròng thấp", conditions: { conditions: [{ metric: "net_margin", operator: "lt", threshold: 0.08, window: "7d" }], logic: "AND" }, actions },
    ],
  });
}
