import { Body, Controller, ForbiddenException, Get, Module, NotFoundException, Param, Patch } from "@nestjs/common";
import { prisma } from "@ecomdash/database";
import type { MembersDto } from "@ecomdash/shared";
import { Acc } from "../common/decorators";
import { Access, canManageMembers, canViewOrg } from "../access/access";
import { accountUrl } from "../digiads/digiads.client";
import { audit } from "./audit";
import { orgMembers, setShopGrants } from "./members";

/**
 * Members of a client organisation (12 §6). Inviting, workspace roles and removal happen in Digiads ID
 * (account.digiads.vn → Workspace) and reach EcomDash by sign-in and webhooks; EcomDash only decides which
 * shops a MEMBER sees. OWNER/ADMIN or DigiAds managers.
 */
@Controller("orgs/:orgId/members")
class MembersController {
  private check(access: Access, orgId: string) {
    if (!canViewOrg(access, orgId)) throw new NotFoundException("Organisation not found");
    if (!canManageMembers(access, orgId)) throw new ForbiddenException("Chỉ chủ hoặc quản trị tổ chức được quản lý thành viên");
  }

  @Get()
  async list(@Acc() access: Access, @Param("orgId") orgId: string): Promise<MembersDto> {
    this.check(access, orgId);
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
    const [shops, members] = await Promise.all([
      prisma.shop.findMany({ where: { organizationId: orgId }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } }),
      orgMembers(orgId),
    ]);
    const personal = !!org.digiadsOrgId?.startsWith("usr_");
    const manageUrl = org.digiadsOrgId && !personal ? accountUrl(`/account/orgs/${org.digiadsOrgId}`) : accountUrl("/account/workspaces");
    return { organizationId: orgId, shops, members, manageUrl, personal };
  }

  @Patch(":userId")
  async update(@Acc() access: Access, @Param("orgId") orgId: string, @Param("userId") userId: string, @Body() b: { shopIds?: string[] }) {
    this.check(access, orgId);
    const m = await prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId } } });
    if (!m || m.status !== "ACTIVE") throw new NotFoundException();
    if (!b.shopIds) return { ok: true };
    await setShopGrants(userId, orgId, b.shopIds, access.userId);
    await audit({ actorId: access.userId, action: "member.shops", organizationId: orgId, targetType: "User", targetId: userId, meta: { shopIds: b.shopIds } });
    return { ok: true };
  }
}

@Module({ controllers: [MembersController] })
export class MembersModule {}
