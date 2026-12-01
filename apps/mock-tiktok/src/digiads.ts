import { createHash, createHmac, randomBytes } from "crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import type { MockConfig } from "./config";

/**
 * Mock of Digiads ID — the shared DigiAds OpenID Provider (account.digiads.vn) — for dev, demo and tests
 * (docs/architecture/07 §7, 12 §6). Same contract as the real one (Digiads ID docs/integration.md):
 * discovery, JWKS (ES256), /authorize (code + PKCE S256), /token (authorization_code, client_credentials),
 * /logout (RP-initiated + back-channel), /v1/entitlements, Standard Webhooks.
 */

type Q = Record<string, string | undefined>;
export interface DUser { sub: string; email: string; name: string }
export interface DOrg { id: string; name: string; members: Record<string, "owner" | "admin" | "billing" | "member"> }
export interface DEnt { plan: string | null; status: string; features: string[]; until: number | null }

const PRODUCT = "ecomdash";
const FEATURES: Record<string, string[]> = {
  "ecomdash-free": ["dashboard"],
  "ecomdash-pro": ["dashboard", "multi_shop", "alerts", "reports"],
  "ecomdash-enterprise": ["dashboard", "multi_shop", "alerts", "reports", "api"],
};

export function demoDirectory() {
  const users: DUser[] = [
    { sub: "usr_admin_digiads", email: "admin@digiads.vn", name: "Quản trị DigiAds" },
    { sub: "usr_mod_digiads", email: "mod@digiads.vn", name: "Mod DigiAds" },
    { sub: "usr_hoasen_owner", email: "owner@hoasen.vn", name: "Chị Lan (Hoa Sen)" },
    { sub: "usr_hoasen_staff", email: "nhanvien@hoasen.vn", name: "Nhân viên Hoa Sen" },
    { sub: "usr_may_owner", email: "owner@thoitrangmay.vn", name: "Anh Minh (Thời Trang Mây)" },
    { sub: "usr_bin_owner", email: "owner@dochoibin.vn", name: "Chị Bình (Đồ Chơi Bin)" },
  ];
  const orgs: DOrg[] = [
    { id: "org_hoasen", name: "Mỹ Phẩm Hoa Sen", members: { usr_hoasen_owner: "owner", usr_hoasen_staff: "member" } },
    { id: "org_thoitrangmay", name: "Thời Trang Mây", members: { usr_may_owner: "owner" } },
    { id: "org_dochoibin", name: "Đồ Chơi Bin", members: { usr_bin_owner: "owner" } },
  ];
  const in30 = Math.floor(Date.now() / 1000) + 30 * 86_400;
  const ents = new Map<string, DEnt>([
    ["org_hoasen", { plan: "ecomdash-pro", status: "active", features: FEATURES["ecomdash-pro"], until: in30 }],
    ["org_thoitrangmay", { plan: "ecomdash-pro", status: "trialing", features: FEATURES["ecomdash-pro"], until: in30 - 16 * 86_400 }],
    ["org_dochoibin", { plan: "ecomdash-free", status: "free", features: FEATURES["ecomdash-free"], until: null }],
  ]);
  return { users, orgs, ents };
}

export async function registerDigiads(app: FastifyInstance, cfg: MockConfig) {
  const c = cfg.digiads;
  const P = new URL(c.issuer).pathname.replace(/\/+$/, ""); // e.g. /digiads
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const kid = `mock-${randomBytes(4).toString("hex")}`;
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid, alg: "ES256", use: "sig" };
  const dir = demoDirectory();
  const codes = new Map<string, { sub: string; orgId: string | null; nonce?: string; challenge: string; redirectUri: string; sid: string; exp: number }>();
  const sessions = new Map<string, string>(); // sid → sub
  const now = () => Math.floor(Date.now() / 1000);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const userBy = (k: string | undefined) => dir.users.find((u) => u.sub === k || u.email === k?.toLowerCase());
  const orgsOf = (sub: string) => dir.orgs.filter((o) => o.members[sub]);

  const entFor = (subject: string) => {
    const e = dir.ents.get(subject);
    return e ? { subject, product: PRODUCT, ...e } : { subject, product: PRODUCT, plan: "ecomdash-free", status: "free", features: FEATURES["ecomdash-free"], until: null };
  };

  const clientAuth = (req: FastifyRequest) => {
    const h = req.headers.authorization ?? "";
    const b = (req.body ?? {}) as Q;
    let id = b.client_id, secret = b.client_secret;
    if (h.startsWith("Basic ")) [id, secret] = Buffer.from(h.slice(6), "base64").toString().split(":").map(decodeURIComponent);
    return id === c.clientId && secret === c.clientSecret;
  };

  /** Standard Webhooks delivery to the RP (signed with webhook secret). */
  async function sendWebhook(type: string, data: Record<string, unknown>) {
    if (!c.webhookUrl) return { status: 0 };
    const id = `msg_${randomBytes(8).toString("hex")}`;
    const ts = String(now());
    const body = JSON.stringify({ type, timestamp: new Date().toISOString(), data });
    const key = Buffer.from(c.webhookSecret.replace(/^whsec_/, ""), "base64");
    const sig = `v1,${createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64")}`;
    const r = await fetch(c.webhookUrl, { method: "POST", headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": sig }, body }).catch(() => null);
    return { status: r?.status ?? 0 };
  }

  async function backchannel(claims: { sub?: string; sid?: string }) {
    if (!c.backchannelLogoutUri) return 0;
    const token = await new SignJWT({ ...claims, events: { "http://schemas.openid.net/event/backchannel-logout": {} }, jti: randomBytes(8).toString("hex") })
      .setProtectedHeader({ alg: "ES256", kid, typ: "logout+jwt" }).setIssuer(c.issuer).setAudience(c.clientId).setIssuedAt().setExpirationTime("2m").sign(privateKey);
    const r = await fetch(c.backchannelLogoutUri, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ logout_token: token }) }).catch(() => null);
    return r?.status ?? 0;
  }

  app.get(`${P}/.well-known/openid-configuration`, async () => ({
    issuer: c.issuer,
    authorization_endpoint: `${c.issuer}/authorize`,
    token_endpoint: `${c.issuer}/token`,
    userinfo_endpoint: `${c.issuer}/userinfo`,
    jwks_uri: `${c.issuer}/jwks.json`,
    end_session_endpoint: `${c.issuer}/logout`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
    code_challenge_methods_supported: ["S256"],
    id_token_signing_alg_values_supported: ["ES256"],
    scopes_supported: ["openid", "profile", "email", "offline_access", "org", "entitlements"],
    backchannel_logout_supported: true,
    backchannel_logout_session_supported: true,
    authorization_response_iss_parameter_supported: true,
  }));
  app.get(`${P}/jwks.json`, async () => ({ keys: [jwk] }));

  /**
   * Sign-in page: pick a demo account and the workspace to use EcomDash as (the real page does email OTP / passkey).
   * `mock_user` (+ `mock_org`, "personal" or org id) approves immediately — for scripts and tests.
   */
  app.get(`${P}/authorize`, async (req, reply) => {
    const q = req.query as Q;
    const back = (params: Record<string, string>) => {
      const u = new URL(q.redirect_uri!);
      for (const [k, v] of Object.entries({ ...params, ...(q.state ? { state: q.state } : {}), iss: c.issuer })) u.searchParams.set(k, v);
      return u.toString();
    };
    if (q.client_id !== c.clientId || !q.redirect_uri || !c.redirectUris.includes(q.redirect_uri)) return reply.code(400).type("text/html").send("<h1>Digiads ID</h1><p>client_id hoặc redirect_uri không hợp lệ</p>");
    if (q.response_type !== "code") return reply.redirect(back({ error: "unsupported_response_type" }));
    if (!q.code_challenge || q.code_challenge_method !== "S256") return reply.redirect(back({ error: "invalid_request", error_description: "Bắt buộc PKCE S256" }));
    if (q.mock_user) {
      const user = userBy(q.mock_user);
      if (!user) return reply.redirect(back({ error: "access_denied" }));
      const mine = orgsOf(user.sub);
      const orgId = q.mock_org === "personal" ? null : q.mock_org ? (mine.find((o) => o.id === q.mock_org)?.id ?? null) : (mine[0]?.id ?? null);
      const code = randomBytes(18).toString("base64url");
      const sid = `sid_${randomBytes(8).toString("hex")}`;
      sessions.set(sid, user.sub);
      codes.set(code, { sub: user.sub, orgId: (q.scope ?? "").split(" ").includes("org") ? orgId : null, nonce: q.nonce, challenge: q.code_challenge, redirectUri: q.redirect_uri, sid, exp: now() + 60 });
      return reply.redirect(back({ code }));
    }
    const self = (extra: Record<string, string>) => `${c.issuer}/authorize?${new URLSearchParams({ ...(q as Record<string, string>), ...extra })}`;
    const hint = q.login_hint?.toLowerCase();
    const rows = dir.users.map((u) => {
      const choices = [...orgsOf(u.sub).map((o) => ({ label: `${o.name} · ${o.members[u.sub]}`, org: o.id })), { label: "Cá nhân", org: "personal" }];
      return `<div class="u${hint === u.email ? " hint" : ""}"><b>${esc(u.name)}</b><small>${esc(u.email)}</small><div>${choices.map((x) => `<a class="ws" data-email="${esc(u.email)}" href="${esc(self({ mock_user: u.email, mock_org: x.org }))}">${esc(x.label)}</a>`).join("")}</div></div>`;
    }).join("");
    reply.type("text/html").send(`<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Digiads ID</title>
<style>body{font-family:system-ui,sans-serif;background:#f3f6fb;margin:0;padding:40px 16px;color:#0b1b3f}.c{max-width:460px;margin:0 auto;background:#fff;border-radius:14px;padding:26px;box-shadow:0 2px 14px rgba(11,27,63,.08)}
h1{font-size:20px;margin:0}.m{color:#5b6b8c;font-size:13px;margin:4px 0 14px}.tag{display:inline-block;background:#fff3cd;color:#7a5b00;font-size:11px;padding:2px 8px;border-radius:99px;margin-bottom:10px}
.u{border:1px solid #e1e7f0;border-radius:10px;padding:10px 12px;margin:8px 0}.u.hint{border-color:#2563eb;background:#eff6ff}.u small{display:block;color:#5b6b8c;font-size:12px}
.ws{display:inline-block;margin:6px 6px 0 0;padding:5px 10px;border-radius:8px;background:#1d4ed8;color:#fff;font-size:12px;text-decoration:none}.ws:hover{background:#1e40af}</style></head>
<body><div class="c"><span class="tag">MOCK — không phải Digiads ID thật</span><h1>Đăng nhập Digiads ID</h1><p class="m">Chọn tài khoản và workspace dùng cho EcomDash (bản thật: email OTP, passkey, Google, Facebook, TikTok).</p>${rows}</div></body></html>`);
  });

  app.post(`${P}/token`, async (req, reply: FastifyReply) => {
    const b = (req.body ?? {}) as Q;
    if (!clientAuth(req)) return reply.code(401).send({ error: "invalid_client" });
    if (b.grant_type === "client_credentials") {
      const scope = (b.scope ?? "entitlements:read").split(" ").filter((s) => ["entitlements:read", "orgs:read", "subscriptions:write"].includes(s)).join(" ");
      const token = await new SignJWT({ scope, client_id: c.clientId }).setProtectedHeader({ alg: "ES256", kid, typ: "at+jwt" }).setIssuer(c.issuer).setSubject(c.clientId).setAudience(c.clientId).setIssuedAt().setExpirationTime("10m").sign(privateKey);
      return { access_token: token, token_type: "Bearer", expires_in: 600, scope };
    }
    if (b.grant_type !== "authorization_code") return reply.code(400).send({ error: "unsupported_grant_type" });
    const code = codes.get(b.code ?? "");
    codes.delete(b.code ?? "");
    if (!code || code.exp < now() || code.redirectUri !== b.redirect_uri) return reply.code(400).send({ error: "invalid_grant" });
    const verifierHash = createHash("sha256").update(b.code_verifier ?? "").digest("base64url");
    if (verifierHash !== code.challenge) return reply.code(400).send({ error: "invalid_grant", error_description: "code_verifier" });
    const user = userBy(code.sub)!;
    const org = code.orgId ? dir.orgs.find((o) => o.id === code.orgId) : undefined;
    const orgClaims = org ? { org_id: org.id, org_role: org.members[user.sub] } : {};
    const idToken = await new SignJWT({ email: user.email, email_verified: true, name: user.name, sid: code.sid, nonce: code.nonce, auth_time: now(), amr: ["otp"], ...orgClaims, ...(org ? { org_name: org.name } : {}) })
      .setProtectedHeader({ alg: "ES256", kid, typ: "JWT" }).setIssuer(c.issuer).setSubject(user.sub).setAudience(c.clientId).setIssuedAt().setExpirationTime("10m").sign(privateKey);
    const accessToken = await new SignJWT({ scope: "openid profile email org entitlements", client_id: c.clientId, sid: code.sid, ...orgClaims, ent: entFor(org?.id ?? user.sub) })
      .setProtectedHeader({ alg: "ES256", kid, typ: "at+jwt" }).setIssuer(c.issuer).setSubject(user.sub).setAudience(c.clientId).setIssuedAt().setExpirationTime("10m").sign(privateKey);
    return { access_token: accessToken, id_token: idToken, token_type: "Bearer", expires_in: 600, scope: "openid profile email org entitlements" };
  });

  /** RP-initiated logout: ends the SSO session and tells every app (back-channel), then returns to the app. */
  app.get(`${P}/logout`, async (req, reply) => {
    const q = req.query as Q;
    let sid: string | undefined;
    try {
      if (q.id_token_hint) sid = JSON.parse(Buffer.from(q.id_token_hint.split(".")[1], "base64url").toString()).sid;
    } catch { /* ignore */ }
    if (sid && sessions.has(sid)) {
      sessions.delete(sid);
      await backchannel({ sid });
    }
    const target = q.post_logout_redirect_uri && c.postLogoutRedirectUris.includes(q.post_logout_redirect_uri) ? q.post_logout_redirect_uri : null;
    if (target) return reply.redirect(target);
    return reply.type("text/html").send("<p>Đã đăng xuất khỏi Digiads ID.</p>");
  });

  app.get(`${P}/v1/entitlements`, async (req, reply) => {
    const q = req.query as Q;
    const auth = req.headers.authorization ?? "";
    if (!auth.startsWith("Bearer ")) return reply.code(401).send({ error: "invalid_token" });
    if (!q.subject) return reply.code(400).send({ error: "invalid_request", message: "subject is required" });
    return { entitlements: [entFor(q.subject)] };
  });

  // ───── dev helpers ─────
  /** Change a plan → entitlements.updated webhook (like a trial starting or a plan expiring). */
  app.post("/__mock/digiads/plan", async (req) => {
    const b = JSON.parse(String(req.body || "{}")) as { subject: string; plan: string | null; status: string; days?: number };
    dir.ents.set(b.subject, { plan: b.plan, status: b.status, features: FEATURES[b.plan ?? ""] ?? [], until: b.days ? now() + b.days * 86_400 : null });
    return sendWebhook("entitlements.updated", { subject: b.subject, product: PRODUCT, status: b.status });
  });
  /** Send any event, e.g. {"type":"org.member_removed","data":{"org_id":"org_hoasen","sub":"usr_hoasen_staff"}}. */
  app.post("/__mock/digiads/event", async (req) => {
    const b = JSON.parse(String(req.body || "{}")) as { type: string; data: Record<string, unknown> };
    if (b.type === "org.member_removed") {
      const o = dir.orgs.find((x) => x.id === b.data.org_id);
      if (o) delete o.members[String(b.data.sub)];
    }
    if (b.type === "org.member_added" || b.type === "org.member_updated") {
      const o = dir.orgs.find((x) => x.id === b.data.org_id);
      if (o) o.members[String(b.data.sub)] = (b.data.role as DOrg["members"][string]) ?? "member";
    }
    if (b.type === "user.updated") {
      const u = userBy(String(b.data.sub));
      if (u && typeof b.data.name === "string") u.name = b.data.name;
    }
    return sendWebhook(b.type, b.data);
  });
  /** Admin suspends a user → back-channel logout with sub only (all sessions). */
  app.post("/__mock/digiads/suspend", async (req) => {
    const b = JSON.parse(String(req.body || "{}")) as { sub: string };
    for (const [sid, sub] of sessions) if (sub === b.sub) sessions.delete(sid);
    return { status: await backchannel({ sub: b.sub }) };
  });
  app.get("/__mock/digiads/users", async () => dir.users.map((u) => ({ ...u, workspaces: orgsOf(u.sub).map((o) => ({ id: o.id, name: o.name, role: o.members[u.sub] })) })));
}
