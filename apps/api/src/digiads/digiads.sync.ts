import { ForbiddenException } from "@nestjs/common";
import { prisma, type MemberRole } from "@ecomdash/database";
import { config } from "../config";
import { audit } from "../orgs/audit";
import { initOrganization, uniqueSlug } from "../orgs/defaults";
import type { AccessClaims, IdClaims } from "./digiads.client";
import { Entitlement, mapOrgRole, mapPlan, pickEntitlement } from "./mapping";

/**
 * Digiads ID is the source of truth for users, workspaces, workspace roles and plans (docs/architecture/12 §6).
 * EcomDash keeps projections keyed by `sub` / `org_id`, plus what only EcomDash knows: DigiAds staff roles,
 * shop grants, TikTok connections and data.
 */

export interface LoginResult {
  userId: string;
  orgId: string | null;
  role: MemberRole | null;
  platformRole: string | null;
}

/** Find or create the user by `sub`; first login links a pre-created user (staff, seeded admin) by verified email. */
async function upsertUser(c: IdClaims) {
  const email = c.email?.toLowerCase() ?? null;
  let user = await prisma.user.findUnique({ where: { digiadsSub: c.sub } });
  if (!user && email && c.email_verified) {
    const byEmail = await prisma.user.findUnique({ where: { email } });
    if (byEmail && !byEmail.digiadsSub) user = await prisma.user.update({ where: { id: byEmail.id }, data: { digiadsSub: c.sub } });
  }
  if (user?.status === "DISABLED") throw new ForbiddenException("Tài khoản đã bị khoá trên EcomDash. Liên hệ DigiAds.");
  // Email is display/contact only; it may move to another account in Digiads ID, so never steal a taken one.
  const emailFree = email && !(await prisma.user.findFirst({ where: { email, NOT: user ? { id: user.id } : undefined } }));
  const profile = { name: c.name ?? user?.name ?? email, avatarUrl: c.picture ?? user?.avatarUrl ?? null, ...(emailFree ? { email } : {}), status: "ACTIVE" as const, lastLoginAt: new Date() };
  return user
    ? prisma.user.update({ where: { id: user.id }, data: profile })
    : prisma.user.create({ data: { digiadsSub: c.sub, ...profile } });
}

/**
 * Organisation for the workspace the user picked in Digiads ID.
 * - `org_id` present → that workspace; a client an admin pre-created for this owner email is bound on first login.
 * - personal (no `org_id`) → the user's personal workspace (key = sub), except for DigiAds staff, who need none.
 */
async function upsertOrg(user: { id: string; email: string | null; name: string | null; platformRole: string | null }, c: IdClaims, a: AccessClaims) {
  const digiadsOrgId = a.org_id ?? c.org_id ?? null;
  const role = digiadsOrgId ? mapOrgRole(a.org_role ?? c.org_role) : "OWNER";
  if (!digiadsOrgId && user.platformRole) return null;
  const key = digiadsOrgId ?? c.sub;
  const name = (digiadsOrgId ? c.org_name : null) ?? user.name ?? user.email ?? "Workspace";

  let org = await prisma.organization.findUnique({ where: { digiadsOrgId: key } });
  let created = false;
  if (!org && user.email && role === "OWNER") {
    const pending = await prisma.organization.findFirst({ where: { pendingOwnerEmail: user.email, digiadsOrgId: null }, orderBy: { createdAt: "asc" } });
    if (pending) {
      org = await prisma.organization.update({ where: { id: pending.id }, data: { digiadsOrgId: key, pendingOwnerEmail: null } });
      await audit({ actorId: user.id, action: "org.bound", organizationId: org.id, targetType: "Organization", targetId: org.id, meta: { digiadsOrgId: key } });
    }
  }
  if (!org) {
    org = await prisma.organization.create({ data: { name, slug: await uniqueSlug(name), plan: "STARTER", digiadsOrgId: key } });
    await initOrganization(org.id, user.email);
    created = true;
  } else if (digiadsOrgId && c.org_name && c.org_name !== org.name) {
    org = await prisma.organization.update({ where: { id: org.id }, data: { name: c.org_name } });
  }
  await prisma.organizationMember.upsert({
    where: { organizationId_userId: { organizationId: org.id, userId: user.id } },
    create: { organizationId: org.id, userId: user.id, role },
    update: { role, status: "ACTIVE" },
  });
  if (created) await audit({ actorId: user.id, action: "org.created", organizationId: org.id, targetType: "Organization", targetId: org.id, meta: { digiadsOrgId: key, via: "digiads_login" } });
  return { orgId: org.id, role };
}

export async function applyEntitlement(orgId: string, ent: Entitlement | null) {
  const c = config();
  await prisma.organization.update({
    where: { id: orgId },
    data: {
      plan: mapPlan(ent, c.DIGIADS_PLAN_MAP),
      entPlan: ent?.plan ?? null,
      entStatus: ent?.status ?? "none",
      entFeatures: ent?.features ?? [],
      entUntil: ent?.until ? new Date(ent.until * 1000) : null,
      entSyncedAt: new Date(),
    },
  });
}

export async function syncLogin(c: IdClaims, a: AccessClaims): Promise<LoginResult> {
  const user = await upsertUser(c);
  const org = await upsertOrg(user, c, a);
  if (org) {
    const ent = pickEntitlement(a.ent, config().DIGIADS_PRODUCT);
    // `ent` describes the workspace (or the person) the token is for — only apply it to that organisation.
    const subject = a.org_id ?? c.org_id ?? c.sub;
    if (!ent || !ent.subject || ent.subject === subject) await applyEntitlement(org.orgId, ent);
  }
  return { userId: user.id, orgId: org?.orgId ?? null, role: org?.role ?? null, platformRole: user.platformRole };
}

/** Webhook events from Digiads ID (Standard Webhooks; integration.md §6). Returns a short note for the log. */
export async function handleEvent(type: string, data: Record<string, unknown>, refreshEntitlement: (subject: string) => Promise<Entitlement | null>): Promise<string> {
  const sub = typeof data.sub === "string" ? data.sub : undefined;
  const digiadsOrgId = typeof data.org_id === "string" ? data.org_id : undefined;
  const user = sub ? await prisma.user.findUnique({ where: { digiadsSub: sub } }) : null;
  const org = digiadsOrgId ? await prisma.organization.findUnique({ where: { digiadsOrgId } }) : null;

  switch (type) {
    case "user.updated": {
      if (!user) return "unknown user";
      const email = typeof data.email === "string" ? data.email.toLowerCase() : null;
      const emailFree = email && !(await prisma.user.findFirst({ where: { email, NOT: { id: user.id } } }));
      await prisma.user.update({
        where: { id: user.id },
        data: { ...(typeof data.name === "string" ? { name: data.name } : {}), ...(typeof data.picture === "string" ? { avatarUrl: data.picture } : {}), ...(emailFree ? { email } : {}) },
      });
      return "user updated";
    }
    case "user.deleted": {
      if (!user) return "unknown user";
      // Personal data protection law: anonymise, end sessions, drop memberships and grants.
      await prisma.$transaction([
        prisma.session.deleteMany({ where: { userId: user.id } }),
        prisma.shopAccess.deleteMany({ where: { userId: user.id } }),
        prisma.organizationMember.deleteMany({ where: { userId: user.id } }),
        prisma.user.update({ where: { id: user.id }, data: { email: null, name: null, avatarUrl: null, digiadsSub: null, platformRole: null, status: "DISABLED" } }),
      ]);
      await audit({ actorId: null, action: "user.deleted", organizationId: null, targetType: "User", targetId: user.id, meta: { source: "digiads" } });
      return "user anonymised";
    }
    case "org.updated": {
      if (!org || typeof data.name !== "string") return "unknown org";
      await prisma.organization.update({ where: { id: org.id }, data: { name: data.name } });
      return "org renamed";
    }
    case "org.member_added":
    case "org.member_updated": {
      // Users who never opened EcomDash are created on their first login; only update known ones.
      if (!org || !user) return "unknown org/user";
      const role = mapOrgRole(typeof data.role === "string" ? data.role : undefined);
      await prisma.organizationMember.upsert({
        where: { organizationId_userId: { organizationId: org.id, userId: user.id } },
        create: { organizationId: org.id, userId: user.id, role },
        update: { role, status: "ACTIVE" },
      });
      await audit({ actorId: null, action: "member.updated", organizationId: org.id, targetType: "User", targetId: user.id, meta: { role, source: "digiads" } });
      return "member upserted";
    }
    case "org.member_removed": {
      if (!org || !user) return "unknown org/user";
      await prisma.$transaction([
        prisma.organizationMember.deleteMany({ where: { organizationId: org.id, userId: user.id } }),
        prisma.shopAccess.deleteMany({ where: { userId: user.id, shop: { organizationId: org.id } } }),
      ]);
      await audit({ actorId: null, action: "member.removed", organizationId: org.id, targetType: "User", targetId: user.id, meta: { source: "digiads" } });
      return "member removed";
    }
    case "entitlements.updated": {
      const subject = typeof data.subject === "string" ? data.subject : undefined;
      if (typeof data.product === "string" && data.product !== config().DIGIADS_PRODUCT) return "other product";
      const target = subject ? await prisma.organization.findUnique({ where: { digiadsOrgId: subject } }) : null;
      if (!target) return "unknown subject";
      await applyEntitlement(target.id, await refreshEntitlement(subject!));
      return "entitlement refreshed";
    }
    default:
      return "ignored";
  }
}
