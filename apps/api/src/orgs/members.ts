import { BadRequestException } from "@nestjs/common";
import { prisma } from "@ecomdash/database";
import type { MemberDto } from "@ecomdash/shared";

/** Members of an organisation (projected from Digiads ID) with the shops each one was granted in EcomDash. */
export async function orgMembers(orgId: string): Promise<MemberDto[]> {
  const rows = await prisma.organizationMember.findMany({
    where: { organizationId: orgId, status: "ACTIVE", userId: { not: null } },
    include: { user: { include: { shopAccess: { where: { shop: { organizationId: orgId } }, select: { shopId: true } } } } },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((m) => ({
    userId: m.userId!, name: m.user!.name, email: m.user!.email, role: m.role,
    shopIds: m.user!.shopAccess.map((s) => s.shopId), lastLoginAt: m.user!.lastLoginAt?.toISOString() ?? null,
  }));
}

/** Replaces the shop grants a user holds inside one organisation. */
export async function setShopGrants(userId: string, orgId: string, shopIds: string[], grantedById: string) {
  const ids = [...new Set(shopIds)];
  const valid = await prisma.shop.count({ where: { id: { in: ids }, organizationId: orgId } });
  if (valid !== ids.length) throw new BadRequestException("Có shop không thuộc tổ chức này");
  await prisma.$transaction([
    prisma.shopAccess.deleteMany({ where: { userId, shop: { organizationId: orgId }, shopId: { notIn: ids } } }),
    ...ids.map((shopId) => prisma.shopAccess.upsert({ where: { userId_shopId: { userId, shopId } }, create: { userId, shopId, grantedById }, update: {} })),
  ]);
}

export function normalizeEmail(email: string | undefined) {
  const e = (email ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new BadRequestException("Email không hợp lệ");
  return e;
}
