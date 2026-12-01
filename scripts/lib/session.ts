/**
 * Scripted browser session for the demo scripts: keeps cookies and signs in through Digiads ID the way a person does
 * (EcomDash /auth/digiads/start → Digiads ID /authorize → EcomDash callback). Against the mock Digiads ID the
 * account/workspace choice is passed as `mock_user` / `mock_org` instead of clicking on its page.
 */
export const API = (process.env.API_PUBLIC_URL ?? "http://localhost:4000") + "/api";
export const MOCK = process.env.MOCK_URL ?? `http://localhost:${process.env.MOCK_TIKTOK_PORT ?? 4010}`;

export class Session {
  cookies = new Map<string, string>();
  constructor(readonly label: string) {}

  async raw(url: string, init: RequestInit = {}) {
    const r = await fetch(url.startsWith("http") ? url : `${API}${url}`, {
      redirect: "manual", ...init,
      headers: { "content-type": "application/json", ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), ...(init.headers ?? {}) },
    });
    for (const c of r.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const k = pair.slice(0, i), v = pair.slice(i + 1);
      if (v) this.cookies.set(k, v);
      else this.cookies.delete(k);
    }
    return r;
  }

  async api<T = any>(path: string, init?: RequestInit): Promise<T> {
    const r = await this.raw(path, init);
    if (!r.ok) throw new Error(`[${this.label}] ${init?.method ?? "GET"} ${path} → ${r.status} ${await r.text()}`);
    return (r.status === 204 ? undefined : r.json()) as Promise<T>;
  }

  post<T = any>(path: string, body: unknown = {}) {
    return this.api<T>(path, { method: "POST", body: JSON.stringify(body) });
  }

  /** "Đăng nhập bằng Digiads ID" as `email`, using workspace `org` ("personal" for none). Returns where EcomDash lands. */
  async login(email: string, org?: string): Promise<string> {
    const start = await this.raw("/auth/digiads/start");
    const authorize = start.headers.get("location");
    if (!authorize) throw new Error(`[${this.label}] /auth/digiads/start → ${start.status} ${await start.text()}`);
    const u = new URL(authorize);
    u.searchParams.set("mock_user", email);
    if (org) u.searchParams.set("mock_org", org);
    const op = await fetch(u, { redirect: "manual" });
    const cb = op.headers.get("location");
    if (!cb) throw new Error(`[${this.label}] Digiads ID /authorize → ${op.status}`);
    const done = await this.raw(cb);
    const dest = decodeURIComponent(done.headers.get("location") ?? "");
    if (!this.cookies.has("ecomdash_session")) throw new Error(`[${this.label}] đăng nhập ${email} không thành công → ${dest}`);
    return dest.replace(/^https?:\/\/[^/]+/, "");
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const mockPost = (path: string, body: unknown) => fetch(`${MOCK}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
