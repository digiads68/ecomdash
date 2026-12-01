import { createHash, randomBytes } from "crypto";
import { BadRequestException, UnauthorizedException } from "@nestjs/common";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { config } from "../config";

/**
 * Relying-party side of Digiads ID (OpenID Connect, docs/architecture/12 §6): Authorization Code + PKCE S256,
 * ID/access token verification against JWKS, client_credentials for /v1 calls, logout_token verification.
 */

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
}

let discovery: { at: number; doc: Discovery } | null = null;
let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let serviceToken: { token: string; exp: number } | null = null;

/** Server-to-server URL: same path, optionally another host (Docker reaches the mock by service name). */
const internal = (url: string) => {
  const c = config();
  return c.DIGIADS_INTERNAL_URL && url.startsWith(c.DIGIADS_ISSUER) ? c.DIGIADS_INTERNAL_URL.replace(/\/+$/, "") + url.slice(c.DIGIADS_ISSUER.length) : url;
};

export function digiadsConfigured(): boolean {
  const c = config();
  return !!(c.DIGIADS_ISSUER && c.DIGIADS_CLIENT_ID && c.DIGIADS_CLIENT_SECRET);
}

export async function getDiscovery(): Promise<Discovery> {
  if (discovery && Date.now() - discovery.at < 3_600_000) return discovery.doc;
  const c = config();
  const r = await fetch(internal(`${c.DIGIADS_ISSUER}/.well-known/openid-configuration`));
  if (!r.ok) throw new Error(`Digiads ID discovery failed: ${r.status}`);
  const doc = (await r.json()) as Discovery;
  if (doc.issuer.replace(/\/+$/, "") !== c.DIGIADS_ISSUER) throw new Error(`Digiads ID issuer mismatch: ${doc.issuer}`);
  discovery = { at: Date.now(), doc };
  jwks = createRemoteJWKSet(new URL(internal(doc.jwks_uri)));
  return doc;
}

const b64url = (b: Buffer) => b.toString("base64url");
export const randomToken = () => b64url(randomBytes(32));
export const pkceChallenge = (verifier: string) => b64url(createHash("sha256").update(verifier).digest());

export const SCOPES = "openid profile email org entitlements";

export async function authorizeUrl(p: { state: string; nonce: string; verifier: string; prompt?: string; loginHint?: string; orgHint?: string }) {
  const c = config();
  const d = await getDiscovery();
  const q = new URLSearchParams({
    response_type: "code", client_id: c.DIGIADS_CLIENT_ID, redirect_uri: c.DIGIADS_REDIRECT_URI, scope: SCOPES,
    state: p.state, nonce: p.nonce, code_challenge: pkceChallenge(p.verifier), code_challenge_method: "S256",
  });
  if (p.prompt) q.set("prompt", p.prompt);
  if (p.loginHint) q.set("login_hint", p.loginHint);
  if (p.orgHint) q.set("org_hint", p.orgHint);
  return `${d.authorization_endpoint}?${q}`;
}

const basicAuth = () => {
  const c = config();
  return `Basic ${Buffer.from(`${encodeURIComponent(c.DIGIADS_CLIENT_ID)}:${encodeURIComponent(c.DIGIADS_CLIENT_SECRET)}`).toString("base64")}`;
};

async function tokenRequest(body: Record<string, string>) {
  const d = await getDiscovery();
  const r = await fetch(internal(d.token_endpoint), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", authorization: basicAuth() },
    body: new URLSearchParams(body),
  });
  const json = (await r.json().catch(() => ({}))) as Record<string, string | number>;
  if (!r.ok) throw new BadRequestException(`Digiads ID: ${json.error ?? r.status}${json.error_description ? ` — ${json.error_description}` : ""}`);
  return json;
}

export async function exchangeCode(code: string, verifier: string) {
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: config().DIGIADS_REDIRECT_URI, code_verifier: verifier });
  return { idToken: String(t.id_token ?? ""), accessToken: String(t.access_token ?? "") };
}

export interface IdClaims extends JWTPayload {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  sid?: string;
  nonce?: string;
  org_id?: string;
  org_name?: string;
  org_role?: string;
}

export interface AccessClaims extends JWTPayload {
  scope?: string;
  org_id?: string;
  org_role?: string;
  ent?: unknown;
}

async function verify<T extends JWTPayload>(jwt: string, typ?: string): Promise<T> {
  await getDiscovery();
  const c = config();
  try {
    const { payload } = await jwtVerify(jwt, jwks!, { issuer: c.DIGIADS_ISSUER, audience: c.DIGIADS_CLIENT_ID, ...(typ ? { typ } : {}), clockTolerance: 60 });
    return payload as T;
  } catch (e) {
    throw new UnauthorizedException(`Token Digiads ID không hợp lệ: ${(e as Error).message}`);
  }
}

export async function verifyIdToken(idToken: string, nonce: string): Promise<IdClaims> {
  const claims = await verify<IdClaims>(idToken);
  if (claims.nonce !== nonce) throw new UnauthorizedException("Token Digiads ID không hợp lệ: nonce");
  if (!claims.sub) throw new UnauthorizedException("Token Digiads ID thiếu sub");
  return claims;
}

export const verifyAccessToken = (accessToken: string) => verify<AccessClaims>(accessToken, "at+jwt");

/** Back-Channel Logout token (OIDC Back-Channel Logout 1.0 §2.6). */
export async function verifyLogoutToken(token: string): Promise<{ sub?: string; sid?: string }> {
  const p = await verify<JWTPayload & { sid?: string; nonce?: string; events?: Record<string, unknown> }>(token, "logout+jwt");
  if (!p.events || !("http://schemas.openid.net/event/backchannel-logout" in p.events)) throw new UnauthorizedException("logout_token thiếu events");
  if (p.nonce) throw new UnauthorizedException("logout_token không được có nonce");
  if (!p.sub && !p.sid) throw new UnauthorizedException("logout_token thiếu sub/sid");
  return { sub: p.sub, sid: p.sid };
}

/** Service token (client_credentials) for /v1 calls — cached until shortly before expiry. */
async function getServiceToken(): Promise<string> {
  if (serviceToken && serviceToken.exp - 30 > Date.now() / 1000) return serviceToken.token;
  const t = await tokenRequest({ grant_type: "client_credentials", scope: "entitlements:read orgs:read" });
  serviceToken = { token: String(t.access_token), exp: Date.now() / 1000 + Number(t.expires_in ?? 300) };
  return serviceToken.token;
}

/** GET /v1/entitlements?subject=&product= with the service token. */
export async function fetchEntitlements(subject: string): Promise<unknown> {
  const c = config();
  const url = `${c.DIGIADS_ISSUER}/v1/entitlements?${new URLSearchParams({ subject, product: c.DIGIADS_PRODUCT })}`;
  const r = await fetch(internal(url), { headers: { authorization: `Bearer ${await getServiceToken()}` } });
  if (!r.ok) throw new Error(`Digiads ID /v1/entitlements → ${r.status}`);
  return r.json();
}

/** RP-initiated logout URL (Digiads ID `/logout`). */
export async function endSessionUrl(idToken: string | null): Promise<string> {
  const c = config();
  const d = await getDiscovery().catch(() => null);
  const base = d?.end_session_endpoint ?? `${c.DIGIADS_ISSUER}/logout`;
  const q = new URLSearchParams({ client_id: c.DIGIADS_CLIENT_ID, post_logout_redirect_uri: `${c.APP_URL}/login` });
  if (idToken) q.set("id_token_hint", idToken);
  return `${base}?${q}`;
}

/** Account portal of Digiads ID: profile, security, workspaces and members. */
export const accountUrl = (path = "") => `${config().DIGIADS_ISSUER}${path}`;

/** Test hook: forget cached discovery/JWKS/service token. */
export function resetDigiadsCache() {
  discovery = null;
  jwks = null;
  serviceToken = null;
}
