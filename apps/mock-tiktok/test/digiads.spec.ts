import { createHash, randomBytes } from "crypto";
import { createServer, type AddressInfo } from "net";
import Fastify from "fastify";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { loadConfig } from "../src/config";
import { registerDigiads } from "../src/digiads";

/** Contract of the mock Digiads ID — same rules as the real OP (Digiads ID docs/integration.md). */
async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

describe("mock Digiads ID", () => {
  const op = Fastify();
  let issuer = "";
  let cfg: ReturnType<typeof loadConfig>["digiads"];
  beforeAll(async () => {
    const port = await freePort();
    issuer = `http://127.0.0.1:${port}/digiads`;
    const c = loadConfig({ MOCK_DIGIADS_ISSUER: issuer, MOCK_DIGIADS_WEBHOOK_URL: "", MOCK_DIGIADS_BACKCHANNEL_URI: "" });
    cfg = c.digiads;
    op.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));
    op.register(require("@fastify/formbody"));
    await registerDigiads(op, c);
    await op.listen({ port, host: "127.0.0.1" });
  }, 20_000);
  afterAll(() => op.close());

  const auth = () => `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`;
  async function login(user: string, org: string | undefined, verifier = randomBytes(32).toString("base64url")) {
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const q = new URLSearchParams({ response_type: "code", client_id: cfg.clientId, redirect_uri: cfg.redirectUris[0], scope: "openid profile email org entitlements", state: "st1", nonce: "n1", code_challenge: challenge, code_challenge_method: "S256", mock_user: user, ...(org ? { mock_org: org } : {}) });
    const r = await fetch(`${issuer}/authorize?${q}`, { redirect: "manual" });
    const loc = new URL(r.headers.get("location")!);
    return { code: loc.searchParams.get("code"), state: loc.searchParams.get("state"), iss: loc.searchParams.get("iss"), verifier };
  }
  const token = (body: Record<string, string>) => fetch(`${issuer}/token`, { method: "POST", headers: { authorization: auth(), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) });

  it("publishes discovery and JWKS", async () => {
    const d = (await (await fetch(`${issuer}/.well-known/openid-configuration`)).json()) as Record<string, unknown>;
    expect(d.issuer).toBe(issuer);
    expect(d.code_challenge_methods_supported).toEqual(["S256"]);
    const jwks = (await (await fetch(`${issuer}/jwks.json`)).json()) as { keys: { alg: string }[] };
    expect(jwks.keys[0].alg).toBe("ES256");
  });

  it("requires PKCE S256", async () => {
    const q = new URLSearchParams({ response_type: "code", client_id: cfg.clientId, redirect_uri: cfg.redirectUris[0], scope: "openid", state: "s" });
    const r = await fetch(`${issuer}/authorize?${q}`, { redirect: "manual" });
    expect(new URL(r.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
  });

  it("issues verifiable ID/access tokens with workspace, role and entitlement; code is single-use", async () => {
    const l = await login("owner@hoasen.vn", "org_hoasen");
    expect(l.state).toBe("st1");
    expect(l.iss).toBe(issuer);
    const r = await token({ grant_type: "authorization_code", code: l.code!, redirect_uri: cfg.redirectUris[0], code_verifier: l.verifier });
    const t = (await r.json()) as { id_token: string; access_token: string };
    const JWKS = createRemoteJWKSet(new URL(`${issuer}/jwks.json`));
    const id = (await jwtVerify(t.id_token, JWKS, { issuer, audience: cfg.clientId })).payload;
    expect(id).toMatchObject({ sub: "usr_hoasen_owner", email: "owner@hoasen.vn", email_verified: true, nonce: "n1", org_id: "org_hoasen", org_role: "owner" });
    const at = (await jwtVerify(t.access_token, JWKS, { issuer, audience: cfg.clientId, typ: "at+jwt" })).payload;
    expect(at.ent).toMatchObject({ subject: "org_hoasen", product: "ecomdash", plan: "ecomdash-pro", status: "active" });
    const again = await token({ grant_type: "authorization_code", code: l.code!, redirect_uri: cfg.redirectUris[0], code_verifier: l.verifier });
    expect(again.status).toBe(400);
  });

  it("rejects a wrong code_verifier and a wrong client secret", async () => {
    const l = await login("owner@dochoibin.vn", undefined);
    const bad = await token({ grant_type: "authorization_code", code: l.code!, redirect_uri: cfg.redirectUris[0], code_verifier: "nope" });
    expect(((await bad.json()) as { error: string }).error).toBe("invalid_grant");
    const r = await fetch(`${issuer}/token`, { method: "POST", headers: { authorization: `Basic ${Buffer.from(`${cfg.clientId}:wrong`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=client_credentials" });
    expect(r.status).toBe(401);
  });

  it("personal sign-in has no org claims; service token reads entitlements", async () => {
    const l = await login("admin@digiads.vn", "personal");
    const t = (await (await token({ grant_type: "authorization_code", code: l.code!, redirect_uri: cfg.redirectUris[0], code_verifier: l.verifier })).json()) as { id_token: string };
    const id = JSON.parse(Buffer.from(t.id_token.split(".")[1], "base64url").toString());
    expect(id.org_id).toBeUndefined();
    const svc = (await (await token({ grant_type: "client_credentials", scope: "entitlements:read" })).json()) as { access_token: string };
    const e = (await (await fetch(`${issuer}/v1/entitlements?subject=org_dochoibin&product=ecomdash`, { headers: { authorization: `Bearer ${svc.access_token}` } })).json()) as { entitlements: { plan: string }[] };
    expect(e.entitlements[0].plan).toBe("ecomdash-free");
  });
});
