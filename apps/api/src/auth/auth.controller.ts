import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Logger, NotFoundException, Post, Query, RawBodyRequest, Req, Res, ServiceUnavailableException } from "@nestjs/common";
import type { Request, Response } from "express";
import * as jwt from "jsonwebtoken";
import { prisma } from "@ecomdash/database";
import type { MeDto } from "@ecomdash/shared";
import { config } from "../config";
import { Acc, Public } from "../common/decorators";
import type { Access } from "../access/access";
import { loadAccess } from "../access/access.loader";
import { orgLinkStatus } from "../orgs/org-status";
import { planDto } from "../orgs/defaults";
import { QueueService } from "../sync/queue.service";
import { accountUrl, authorizeUrl, digiadsConfigured, endSessionUrl, exchangeCode, fetchEntitlements, randomToken, verifyAccessToken, verifyIdToken, verifyLogoutToken } from "../digiads/digiads.client";
import { handleEvent, syncLogin } from "../digiads/digiads.sync";
import { pickEntitlement, verifyWebhookSignature } from "../digiads/mapping";
import { createSession, expireSessionCookie, setSessionCookie } from "./session";

/** Short-lived cookie that carries state / nonce / PKCE verifier between /start and /callback. */
const FLOW_COOKIE = "ecomdash_oidc";
const FLOW_PATH = "/api/auth/digiads";

export async function buildMe(userId: string, currentOrganizationId: string | null = null): Promise<MeDto> {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const access = await loadAccess(userId);
  const orgIds = [...new Set([...Object.keys(access.orgRoles), ...(Object.values(access.shopGrants).filter(Boolean) as string[])])];
  const orgs = await prisma.organization.findMany({ where: { id: { in: orgIds } }, orderBy: { createdAt: "asc" } });
  return {
    user: { id: user.id, name: user.name, email: user.email, avatarUrl: user.avatarUrl },
    platformRole: user.platformRole,
    organizations: await Promise.all(orgs.map(async (o) => {
      const role = access.orgRoles[o.id] ?? null;
      return { id: o.id, name: o.name, role, canEdit: role === "OWNER" || role === "ADMIN", status: await orgLinkStatus(o.id), plan: planDto(o), personal: !!o.digiadsOrgId?.startsWith("usr_") };
    })),
    currentOrganizationId: currentOrganizationId && orgIds.includes(currentOrganizationId) ? currentOrganizationId : null,
    accountUrl: accountUrl(),
    demo: config().DEMO_MODE === "true",
  };
}

const safeReturn = (p: unknown) => (typeof p === "string" && p.startsWith("/") && !p.startsWith("//") ? p : null);

@Controller()
export class AuthController {
  private readonly logger = new Logger("DigiadsID");
  constructor(private readonly queue: QueueService) {}

  @Public()
  @Get("health")
  health() {
    return { ok: true, time: new Date().toISOString() };
  }

  @Get("me")
  async me(@Acc() access: Access, @Req() req: Request & { session?: { currentOrgId?: string | null } }) {
    return buildMe(access.userId, req.session?.currentOrgId ?? null);
  }

  /**
   * "Đăng nhập bằng Digiads ID" (12 §6): Authorization Code + PKCE S256 to the shared Digiads OpenID Provider.
   * `prompt=select_account` switches workspace; `login_hint` pre-fills the email.
   */
  @Public()
  @Get("auth/digiads/start")
  async start(@Query("returnTo") returnTo: string | undefined, @Query("prompt") prompt: string | undefined, @Query("login_hint") loginHint: string | undefined, @Res() res: Response) {
    if (!digiadsConfigured()) throw new ServiceUnavailableException("Chưa cấu hình Digiads ID (DIGIADS_CLIENT_ID / DIGIADS_CLIENT_SECRET)");
    const flow = { state: randomToken(), nonce: randomToken(), verifier: randomToken(), returnTo: safeReturn(returnTo) };
    res.cookie(FLOW_COOKIE, jwt.sign(flow, config().STATE_JWT_SECRET, { expiresIn: "10m" }), {
      httpOnly: true, sameSite: "lax", secure: config().API_PUBLIC_URL.startsWith("https://"), maxAge: 10 * 60_000, path: FLOW_PATH,
    });
    const allowedPrompt = prompt === "select_account" || prompt === "login" ? prompt : undefined;
    res.redirect(await authorizeUrl({ state: flow.state, nonce: flow.nonce, verifier: flow.verifier, prompt: allowedPrompt, loginHint: loginHint?.slice(0, 200) }));
  }

  @Public()
  @Get("auth/digiads/callback")
  async callback(@Query() q: Record<string, string | undefined>, @Req() req: Request, @Res() res: Response) {
    const app = config().APP_URL;
    const fail = (msg: string) => res.redirect(`${app}/login?error=${encodeURIComponent(msg)}`);
    res.cookie(FLOW_COOKIE, "", { httpOnly: true, maxAge: 0, path: FLOW_PATH });
    if (q.error) return fail(q.error === "access_denied" ? "Bạn đã huỷ đăng nhập" : `${q.error}${q.error_description ? `: ${q.error_description}` : ""}`);
    const raw = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${FLOW_COOKIE}=`))?.slice(FLOW_COOKIE.length + 1);
    let flow: { state: string; nonce: string; verifier: string; returnTo: string | null };
    try {
      flow = jwt.verify(decodeURIComponent(raw ?? ""), config().STATE_JWT_SECRET) as typeof flow;
    } catch {
      return fail("Phiên đăng nhập đã hết hạn, vui lòng thử lại");
    }
    if (!q.code || q.state !== flow.state) return fail("Yêu cầu đăng nhập không hợp lệ (state)");
    if (q.iss && q.iss.replace(/\/+$/, "") !== config().DIGIADS_ISSUER) return fail("Yêu cầu đăng nhập không hợp lệ (iss)");
    try {
      const t = await exchangeCode(q.code, flow.verifier);
      const idClaims = await verifyIdToken(t.idToken, flow.nonce);
      const atClaims = t.accessToken ? await verifyAccessToken(t.accessToken).catch(() => ({})) : {};
      const r = await syncLogin(idClaims, atClaims);
      const token = await createSession(r.userId, req.headers["user-agent"], { digiadsSid: idClaims.sid ?? null, idToken: t.idToken, currentOrgId: r.orgId });
      setSessionCookie(res, token);
      const me = await buildMe(r.userId, r.orgId);
      const org = me.organizations.find((o) => o.id === r.orgId);
      const staffHome = me.platformRole === "SUPER_ADMIN" || me.platformRole === "ADMIN" ? "/admin/clients" : "/dashboard";
      const dest = org && org.canEdit && !org.status.ready && !org.status.onboardedAt ? "/onboarding" : flow.returnTo ?? (r.orgId ? "/dashboard" : staffHome);
      return res.redirect(`${app}${dest}`);
    } catch (e) {
      this.logger.warn(`login failed: ${(e as Error).message}`);
      return fail((e as Error).message);
    }
  }

  /** Ends the EcomDash session and returns the Digiads ID logout URL (single sign-out across DigiAds apps). */
  @Public()
  @Post("auth/logout")
  @HttpCode(200)
  async logout(@Req() req: Request & { sessionId?: string }, @Res({ passthrough: true }) res: Response) {
    let idToken: string | null = null;
    if (req.sessionId) {
      const s = await prisma.session.findUnique({ where: { id: req.sessionId } });
      idToken = s?.idToken ?? null;
      await prisma.session.deleteMany({ where: { id: req.sessionId } });
    }
    expireSessionCookie(res);
    return { ok: true, logoutUrl: digiadsConfigured() ? await endSessionUrl(idToken) : null };
  }

  /** OIDC Back-Channel Logout: Digiads ID ends a session (`sid`) or every session of a user (`sub` only). */
  @Public()
  @Post("auth/digiads/backchannel-logout")
  @HttpCode(200)
  async backchannel(@Body() b: { logout_token?: string }) {
    if (!b?.logout_token) throw new BadRequestException("logout_token is required");
    const t = await verifyLogoutToken(b.logout_token);
    if (t.sid) {
      const r = await prisma.session.deleteMany({ where: { digiadsSid: t.sid } });
      this.logger.log(`back-channel logout sid → ${r.count} session(s)`);
    } else if (t.sub) {
      const user = await prisma.user.findUnique({ where: { digiadsSub: t.sub } });
      const r = user ? await prisma.session.deleteMany({ where: { userId: user.id } }) : { count: 0 };
      this.logger.log(`back-channel logout sub → ${r.count} session(s)`);
    }
    return {};
  }

  /** Digiads ID webhooks (Standard Webhooks): user.*, org.*, entitlements.updated. Deduplicated by webhook-id. */
  @Public()
  @Post("webhooks/digiads")
  @HttpCode(204)
  async webhook(@Req() req: RawBodyRequest<Request>, @Headers("webhook-id") id: string | undefined, @Headers("webhook-timestamp") ts: string | undefined, @Headers("webhook-signature") sig: string | undefined) {
    const body = req.rawBody?.toString("utf8") ?? "";
    if (!verifyWebhookSignature(config().DIGIADS_WEBHOOK_SECRET, id, ts, sig, body)) throw new BadRequestException("invalid signature");
    const fresh = await this.queue.connection.set(`digiads:webhook:${id}`, "1", "EX", 7 * 86_400, "NX");
    if (!fresh) return;
    const event = JSON.parse(body) as { type: string; data?: Record<string, unknown> };
    const note = await handleEvent(event.type, event.data ?? {}, async (subject) => pickEntitlement(await fetchEntitlements(subject), config().DIGIADS_PRODUCT));
    this.logger.log(`webhook ${event.type}: ${note}`);
  }

  @Post("auth/sessions/revoke-others")
  @HttpCode(200)
  async revokeOthers(@Acc() access: Access, @Req() req: Request & { sessionId?: string }) {
    const r = await prisma.session.deleteMany({ where: { userId: access.userId, id: { not: req.sessionId } } });
    return { revoked: r.count };
  }

  /** Demo accounts of the mock Digiads ID (only with DEMO_MODE=true). */
  @Get("auth/demo-accounts")
  @Public()
  demoAccounts() {
    if (config().DEMO_MODE !== "true") throw new NotFoundException();
    return [
      { email: "admin@digiads.vn", role: "Super admin DigiAds" },
      { email: "mod@digiads.vn", role: "Mod DigiAds (2 shop của 2 khách)" },
      { email: "owner@hoasen.vn", role: "Chủ shop Hoa Sen (workspace Hoa Sen)" },
      { email: "nhanvien@hoasen.vn", role: "Nhân viên Hoa Sen (1 shop)" },
      { email: "owner@dochoibin.vn", role: "Chủ Đồ Chơi Bin (chưa gắn Ads)" },
    ];
  }
}
