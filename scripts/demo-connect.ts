/**
 * Builds the three demo clients through the real API endpoints (docs/architecture/12 §8), against the mock TikTok and
 * the mock Digiads ID (everyone signs in with Digiads ID; workspaces and plans come from it):
 *  - Mỹ Phẩm Hoa Sen: owner signs in (workspace org_hoasen, Pro) → links TikTok Shop + TikTok Ads → staff member gets 1 shop
 *  - Thời Trang Mây: authorized the app from the App Store (unassigned) → DigiAds creates the client for the owner's email and
 *    links shop + ads on their behalf → the owner's first Digiads ID login binds their workspace to it
 *  - Đồ Chơi Bin: owner signs in (Free plan) and links TikTok Shop only, no ads yet → sees "Hoàn tất kết nối"
 *  - DigiAds Mod is given one shop of Hoa Sen and the shop of Thời Trang Mây
 * Then waits for the backfill and enters sample costs. Safe to re-run.
 */
import { MOCK, Session, sleep } from "./lib/session";

const mockCode = async (q: string) => ((await (await fetch(`${MOCK}/__mock/auto-authorize?${q}`)).json()) as { code: string }).code;
const stateOf = (url: string) => new URL(url).searchParams.get("state")!;

async function callback(s: Session, path: string) {
  const r = await s.raw(path);
  const loc = decodeURIComponent(r.headers.get("location") ?? "");
  if (loc.includes("error=")) throw new Error(`[${s.label}] ${path.split("?")[0]} → ${loc}`);
  return loc;
}

/** The client's own "Kết nối TikTok Shop" (onboarding step 1) as a given mock seller. */
async function linkShop(s: Session, seller: string, orgId: string) {
  const { url } = await s.api<{ url: string }>(`/connections/shop/authorize-url?orgId=${orgId}&returnTo=/onboarding`);
  const loc = await callback(s, `/connections/shop/callback?code=${await mockCode(`kind=shop&seller=${seller}`)}&state=${encodeURIComponent(stateOf(url))}`);
  console.log(`✓ ${s.label}: gắn TikTok Shop → ${loc.split("?")[1]}`);
}

async function linkAds(s: Session, account: string, orgId: string) {
  const { url } = await s.api<{ url: string }>(`/connections/ads/authorize-url?orgId=${orgId}&returnTo=/onboarding`);
  const loc = await callback(s, `/connections/ads/callback?auth_code=${await mockCode(`kind=ads&account=${account}`)}&state=${encodeURIComponent(stateOf(url))}`);
  console.log(`✓ ${s.label}: gắn TikTok Ads → ${loc.split("?")[1]}`);
}

const orgByName = async (admin: Session, name: string) => (await admin.api<{ id: string; name: string }[]>("/admin/orgs")).find((o) => o.name === name);

async function hoaSen(admin: Session) {
  if (await orgByName(admin, "Mỹ Phẩm Hoa Sen")) { console.log("• Hoa Sen đã có — bỏ qua"); return; }
  const owner = new Session("Hoa Sen");
  const dest = await owner.login("owner@hoasen.vn", "org_hoasen");
  const orgId = (await owner.api("/me")).currentOrganizationId as string;
  console.log(`✓ Hoa Sen: đăng nhập Digiads ID (workspace Mỹ Phẩm Hoa Sen) → ${dest}`);
  await linkShop(owner, "hoasen", orgId);
  await linkAds(owner, "hoasen", orgId);
  await owner.post(`/connections/orgs/${orgId}/onboarded`);
  // The staff member is already in the Digiads ID workspace (member); the first login brings them into EcomDash.
  await new Session("Nhân viên").login("nhanvien@hoasen.vn", "org_hoasen");
  const { shops, members } = await owner.api(`/orgs/${orgId}/members`);
  const home = shops.find((x: { name: string }) => x.name.includes("Home")) ?? shops[0];
  const staff = members.find((m: { email: string }) => m.email === "nhanvien@hoasen.vn");
  await owner.api(`/orgs/${orgId}/members/${staff.userId}`, { method: "PATCH", body: JSON.stringify({ shopIds: [home.id] }) });
  console.log(`✓ Hoa Sen: nhanvien@hoasen.vn (thành viên workspace) chỉ xem "${home.name}"`);
}

async function thoiTrangMay(admin: Session) {
  if (await orgByName(admin, "Thời Trang Mây")) { console.log("• Thời Trang Mây đã có — bỏ qua"); return; }
  // 1. Seller authorized the app in the Seller Center App Store — no state, lands in the unassigned pool.
  const { url } = (await (await fetch(`${MOCK}/__mock/app-store-authorize?seller=may&follow=0`)).json()) as { url: string };
  await callback(new Session("App Store"), `/connections/shop/callback${new URL(url).search}`);
  console.log("✓ Thời Trang Mây: uỷ quyền từ App Store → kho chưa gán");
  // 2. DigiAds Business Center (agency) — sees the ad accounts clients shared with DigiAds.
  const agency = await admin.api<unknown[]>("/admin/agency");
  if (!agency.length) {
    const { url: aurl } = await admin.post<{ url: string }>("/admin/agency/authorize-url");
    const loc = await callback(admin, `/connections/ads/callback?auth_code=${await mockCode("kind=ads&account=digiads")}&state=${encodeURIComponent(stateOf(aurl))}`);
    console.log(`✓ DigiAds: kết nối Business Center agency → ${loc.split("?")[1]}`);
  }
  // 3. Admin creates the client for its owner's email and links shop + ads on their behalf.
  const { id } = await admin.post<{ id: string }>("/admin/orgs", { name: "Thời Trang Mây", ownerEmail: "owner@thoitrangmay.vn" });
  const pool = await admin.api("/admin/pool");
  const seller = pool.sellerAuthorizations.find((a: { sellerName: string }) => a.sellerName === "Thời Trang Mây");
  const adv = pool.advertisers.find((a: { name: string }) => a.name.startsWith("Thời Trang Mây"));
  await admin.post(`/admin/orgs/${id}/assign-seller`, { sellerAuthorizationId: seller.id });
  await admin.post(`/admin/orgs/${id}/assign-advertiser`, { advertiserId: adv.id });
  console.log("✓ Thời Trang Mây: admin tạo khách (chờ owner@thoitrangmay.vn), gắn thay shop + tài khoản QC từ BC DigiAds");
  // 4. The owner signs in with Digiads ID → their workspace is bound to this client (no duplicate organisation).
  const owner = new Session("Thời Trang Mây");
  await owner.login("owner@thoitrangmay.vn", "org_thoitrangmay");
  const me = await owner.api("/me");
  if (me.currentOrganizationId !== id) throw new Error("Thời Trang Mây: workspace không gắn vào khách admin đã tạo");
  console.log("✓ Thời Trang Mây: chủ shop đăng nhập Digiads ID → workspace gắn vào khách sẵn có");
}

async function doChoiBin(admin: Session) {
  if (await orgByName(admin, "Đồ Chơi Bin")) { console.log("• Đồ Chơi Bin đã có — bỏ qua"); return; }
  const owner = new Session("Đồ Chơi Bin");
  await owner.login("owner@dochoibin.vn", "org_dochoibin");
  await linkShop(owner, "bin", (await owner.api("/me")).currentOrganizationId);
  console.log("✓ Đồ Chơi Bin: chỉ gắn TikTok Shop, chưa gắn Ads (gói Free → 1 shop)");
}

async function giveModShops(admin: Session) {
  const { staff, shops } = await admin.api("/admin/staff");
  const mod = staff.find((u: { email: string }) => u.email === "mod@digiads.vn");
  if (!mod) return;
  const pick = [shops.find((x: { name: string }) => x.name.includes("Beauty")), shops.find((x: { name: string }) => x.name.includes("Mây"))].filter(Boolean);
  await admin.api(`/admin/staff/${mod.id}`, { method: "PATCH", body: JSON.stringify({ shopIds: pick.map((x: { id: string }) => x.id) }) });
  console.log(`✓ Mod DigiAds xem: ${pick.map((x: { name: string }) => x.name).join(", ")}`);
}

async function waitForBackfill(admin: Session, orgIds: string[]) {
  for (let i = 0; i < 200; i++) {
    const all = (await Promise.all(orgIds.map((o) => admin.api<any[]>(`/sync/status?orgId=${o}`)))).flat();
    const need = ["orders", "products", "returns", "finance"];
    const done = need.every((r) => all.some((x) => x.resource === r && x.status === "OK")) && all.some((x) => x.resource === "ads_reports" && x.status === "OK");
    const failed = all.filter((x) => x.status === "ERROR");
    process.stdout.write(`\r… ${all.filter((x) => x.status === "OK").length}/${all.length} sync jobs done${failed.length ? `, ${failed.length} error` : ""}   `);
    if (done && all.every((x) => x.status !== "RUNNING" && x.status !== "IDLE")) { console.log(); return; }
    await sleep(2000);
  }
  throw new Error("Backfill did not finish in 7 minutes — check the API log");
}

async function enterCosts(admin: Session) {
  const shops = await admin.api<{ id: string; name: string; organizationId: string }[]>("/shops");
  const back = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10);
  for (const shop of shops) {
    const skus = await admin.api<{ items: { skuId: string; salePrice: number }[] }>(`/costs/skus?shopId=${shop.id}&pageSize=500`);
    // ~80% of SKUs get a cost; the rest stay on the default % so the "missing cost" warning shows.
    const items = skus.items
      .filter((_, i) => i % 5 !== 3)
      .map((s, i) => ({ skuId: s.skuId, unitCost: Math.round((s.salePrice * (0.3 + ((i * 7) % 17) / 100)) / 1000) * 1000, effectiveFrom: back }));
    if (items.length) await admin.api("/costs/skus", { method: "PUT", body: JSON.stringify({ shopId: shop.id, items }) });
    const existing = await admin.api<unknown[]>(`/costs/items?shopId=${shop.id}`);
    if (!existing.length) {
      const big = shop.name.includes("Beauty");
      const add = (b: object) => admin.post("/costs/items", { shopId: shop.id, effectiveFrom: back, ...b });
      await add({ name: "Đóng gói + băng keo", method: "PER_ORDER", amount: 3500, appliesTo: "SHIPPED" });
      await add({ name: "Quà tặng kèm", method: "PER_ORDER", amount: 6000, appliesTo: "SUCCESS" });
      await add({ name: "Lương CSKH", method: "MONTHLY_FIXED", amount: big ? 12_000_000 : 6_000_000 });
      await add({ name: "Thuê kho", method: "MONTHLY_FIXED", amount: big ? 6_000_000 : 3_000_000 });
    }
    const reports = await admin.api<{ shopId: string }[]>(`/reports/configs?orgId=${shop.organizationId}`);
    if (!reports.some((r) => r.shopId === shop.id)) {
      await admin.post(`/reports/configs?orgId=${shop.organizationId}`, { shopId: shop.id, frequency: "weekly", dayOfWeek: 1, recipientEmail: "baocao@digiads.vn" });
    }
    console.log(`✓ ${shop.name}: giá vốn ${items.length}/${skus.items.length} SKU, chi phí tự nhập, báo cáo tuần`);
  }
}

async function waitForPnl(admin: Session) {
  const shops = await admin.api<{ id: string; name: string }[]>("/shops");
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    const sums = await Promise.all(shops.map((s) => admin.api<any>(`/pnl/summary?shopId=${s.id}`)));
    if (sums.every((s) => s.orders.paid.count > 0 && s.dataQuality.missingCostSkus < 20)) {
      for (const [i, s] of sums.entries()) {
        const roas = s.roas.real != null ? `ROAS TikTok ${s.roas.tiktok?.toFixed(2)} → thực ${s.roas.real?.toFixed(2)}` : "chưa có QC";
        console.log(`  ${shops[i].name}: ${s.orders.paid.count} đơn · doanh thu thực ${Math.round(s.kpis.realizedRevenue.value).toLocaleString("vi-VN")}₫ · ${roas} · lãi ròng ${Math.round(s.kpis.netProfit.value).toLocaleString("vi-VN")}₫`);
      }
      return;
    }
  }
}

async function main() {
  const admin = new Session("DigiAds admin");
  await admin.login("admin@digiads.vn", "personal");
  if ((await admin.api("/me")).platformRole !== "SUPER_ADMIN") throw new Error("admin@digiads.vn chưa là Super admin — đã chạy seed chưa? (pnpm --filter @ecomdash/database db:seed)");
  await hoaSen(admin);
  await thoiTrangMay(admin);
  await doChoiBin(admin);
  await giveModShops(admin);
  const orgs = await admin.api<{ id: string; status: { shopLinked: boolean } }[]>("/admin/orgs");
  await waitForBackfill(admin, orgs.filter((o) => o.status.shopLinked).map((o) => o.id));
  await enterCosts(admin);
  await waitForPnl(admin);
  console.log(`✓ Demo sẵn sàng → http://localhost:3000 — "Đăng nhập bằng Digiads ID" (Digiads ID giả: chọn tài khoản + workspace)
    admin@digiads.vn        Super admin DigiAds — 3 khách, 4 shop
    mod@digiads.vn          Mod DigiAds — 2 shop của 2 khách
    owner@hoasen.vn         Chủ workspace Mỹ Phẩm Hoa Sen — 2 shop (gói Pro)
    nhanvien@hoasen.vn      Thành viên Hoa Sen — 1 shop, chỉ xem
    owner@thoitrangmay.vn   Chủ Thời Trang Mây — khách do DigiAds gắn thay (dùng thử Pro)
    owner@dochoibin.vn      Chủ Đồ Chơi Bin — chưa gắn Ads (gói Free)`);
}

main().catch((e) => {
  console.error("\n✗", e.message);
  process.exit(1);
});
