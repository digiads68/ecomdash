/**
 * End-to-end access check against a running API after `pnpm demo:connect` (docs/architecture/12 §11):
 * each demo account sees exactly its shops, out-of-scope shops are 404, read-only roles get 403 on edits,
 * the shop-side ad signals / common watermark are present, and Digiads ID sign-in, workspace binding, webhooks,
 * back-channel logout and entitlements work. Exit code 1 on any failure.
 */
import { mockPost, Session } from "./lib/session";

let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? "✓" : "✗"} ${label}`);
  if (!ok) failures++;
};

/** Signs in through (mock) Digiads ID and returns small helpers bound to that session. */
async function as(email: string, org?: string) {
  const s = new Session(email);
  await s.login(email, org);
  const call = (path: string, init: RequestInit = {}) => s.raw(path, init);
  return { s, call, json: async <T = any>(path: string) => (await call(path)).json() as Promise<T> };
}

async function main() {
  const admin = await as("admin@digiads.vn", "personal");
  const mod = await as("mod@digiads.vn", "personal");
  const owner = await as("owner@hoasen.vn", "org_hoasen");
  const member = await as("nhanvien@hoasen.vn", "org_hoasen");

  const all = await admin.json<{ id: string; name: string; organizationId: string; organizationName: string }[]>("/shops");
  const byName = (s: string) => all.find((x) => x.name.includes(s))!;
  check(all.length === 4 && new Set(all.map((s) => s.organizationId)).size === 3, `Super admin: 4 shop / 3 khách (${all.length})`);
  const modShops = await mod.json<{ name: string }[]>("/shops");
  check(modShops.length === 2 && new Set(modShops.map((s: any) => s.organizationId)).size === 2, `Mod: 2 shop của 2 khách (${modShops.map((s) => s.name).join(", ")})`);
  const ownerShops = await owner.json<{ name: string }[]>("/shops");
  check(ownerShops.length === 2 && ownerShops.every((s) => s.name.startsWith("Hoa Sen")), "Chủ Hoa Sen: 2 shop Hoa Sen");
  const memberShops = await member.json<{ name: string; canEdit: boolean }[]>("/shops");
  check(memberShops.length === 1 && !memberShops[0].canEdit, `Nhân viên Hoa Sen: 1 shop, chỉ xem (${memberShops[0]?.name})`);

  const may = byName("Mây"), bin = byName("Bin"), beauty = byName("Beauty");
  check((await owner.call(`/pnl/summary?shopId=${may.id}`)).status === 404, "Chủ Hoa Sen mở shop Thời Trang Mây → 404");
  check((await member.call(`/pnl/summary?shopId=${beauty.id}`)).status === 404, "Nhân viên mở shop không được giao → 404");
  check((await mod.call(`/pnl/summary?shopId=${bin.id}`)).status === 404, "Mod mở shop không được giao → 404");
  check((await mod.call(`/pnl/summary?shopId=${may.id}`)).status === 200, "Mod mở shop được giao → 200");
  const memberShop = all.find((s) => s.name === memberShops[0].name)!;
  check((await member.call("/costs/items", { method: "POST", body: JSON.stringify({ shopId: memberShop.id, name: "x", method: "PER_ORDER", amount: 1, effectiveFrom: "2026-01-01" }) })).status === 403, "Nhân viên thêm chi phí → 403");
  check((await mod.call("/costs/items", { method: "POST", body: JSON.stringify({ shopId: may.id, name: "x", method: "PER_ORDER", amount: 1, effectiveFrom: "2026-01-01" }) })).status === 403, "Mod thêm chi phí → 403");
  check((await mod.call("/admin/orgs")).status === 403, "Mod mở trang quản trị → 403");
  check((await owner.call("/admin/pool")).status === 403, "Chủ shop mở kho chưa gán → 403");
  check((await member.call(`/orgs/${memberShop.organizationId}/members`)).status === 403, "Nhân viên quản lý thành viên → 403");

  const detail = await admin.json(`/admin/orgs/${may.organizationId}`);
  check(detail.audit.some((a: any) => a.action === "shop.assigned") && detail.audit.some((a: any) => a.action === "ads.assigned"), "Gắn thay khách Thời Trang Mây có nhật ký (shop.assigned, ads.assigned)");
  check(detail.advertisers[0]?.via.includes("AGENCY_BC"), "Tài khoản QC Thời Trang Mây đồng bộ qua BC DigiAds");
  const hs = await admin.json(`/admin/orgs/${beauty.organizationId}`);
  check(hs.advertisers.some((a: any) => a.via.includes("CLIENT") && a.via.includes("AGENCY_BC")), "Hoa Sen Beauty — Ads có 2 nguồn token (khách + BC DigiAds)");
  const binOrg = (await admin.json<any[]>("/admin/orgs")).find((o) => o.id === bin.organizationId);
  check(binOrg.status.shopLinked && !binOrg.status.adsLinked && !binOrg.status.ready, "Đồ Chơi Bin: đã gắn Shop, chưa gắn Ads → chưa sẵn sàng");

  let wm: any = {};
  for (let i = 0; i < 60 && !(wm.shopSyncedTo && wm.adsSyncedTo); i++) {
    wm = await admin.json(`/sync/watermark?orgId=${beauty.organizationId}`);
    if (!(wm.shopSyncedTo && wm.adsSyncedTo)) await new Promise((r) => setTimeout(r, 3000));
  }
  check(!!wm.shopSyncedTo && !!wm.adsSyncedTo && wm.shopOk && wm.adsOk, `Mốc đồng bộ chung Hoa Sen: shop ${wm.shopSyncedTo} · ads ${wm.adsSyncedTo} · trễ ${wm.adsLagMinutes} phút`);
  const mayQ = (await admin.json(`/pnl/summary?shopId=${may.id}`)).dataQuality;
  check(mayQ.shopGmvMaxAdFee > 0 && mayQ.gmvMaxFeeGap != null && mayQ.gmvMaxFeeGap < 0.1, `Thời Trang Mây: phí GMV Max phía Shop khớp Ads API (lệch ${(mayQ.gmvMaxFeeGap * 100).toFixed(1)}%)`);
  const hsQ = (await admin.json(`/pnl/summary?shopId=${beauty.id}`)).dataQuality;
  check(hsQ.adsPaidFromBalance > 0 && hsQ.gmvMaxRevenueShare > 0, `Hoa Sen Beauty: QC trừ số dư ${Math.round(hsQ.adsPaidFromBalance).toLocaleString("vi-VN")}₫, ${(hsQ.gmvMaxRevenueShare * 100).toFixed(0)}% doanh thu từ GMV Max`);

  // ───── Digiads ID (12 §6) ─────
  const orgs = await admin.json<any[]>("/admin/orgs");
  const mayOrg = orgs.find((o) => o.id === may.organizationId);
  check(orgs.filter((o) => o.name === "Thời Trang Mây").length === 1 && mayOrg.digiadsLinked && !mayOrg.pendingOwnerEmail, "Chủ Thời Trang Mây đăng nhập Digiads ID → gắn vào khách admin tạo sẵn, không tạo trùng");
  const hsOrg = orgs.find((o) => o.id === beauty.organizationId);
  check(hsOrg.plan.plan === "PRO" && hsOrg.plan.entStatus === "active", `Gói Hoa Sen từ entitlement Digiads ID: ${hsOrg.plan.entPlan} (${hsOrg.plan.entStatus}) → ${hsOrg.plan.plan}`);
  const binOrgRow = orgs.find((o) => o.id === bin.organizationId);
  check(binOrgRow.plan.plan === "STARTER" && binOrgRow.plan.maxShops === 1, `Gói Đồ Chơi Bin: ${binOrgRow.plan.entPlan} → tối đa ${binOrgRow.plan.maxShops} shop`);
  check((await owner.call("/auth/login", { method: "POST", body: JSON.stringify({ email: "owner@hoasen.vn", password: "demo12345" }) })).status === 404, "Không còn đăng nhập bằng mật khẩu riêng của EcomDash");

  // Plan upgrade in Digiads ID → webhook entitlements.updated → plan changes
  await mockPost("/__mock/digiads/plan", { subject: "org_dochoibin", plan: "ecomdash-pro", status: "trialing", days: 14 });
  const binAfter = (await admin.json<any[]>("/admin/orgs")).find((o) => o.id === bin.organizationId);
  check(binAfter.plan.plan === "PRO" && binAfter.plan.entStatus === "trialing", `Webhook entitlements.updated: Đồ Chơi Bin dùng thử ${binAfter.plan.entPlan} → ${binAfter.plan.maxShops} shop`);
  await mockPost("/__mock/digiads/plan", { subject: "org_dochoibin", plan: "ecomdash-free", status: "free" });

  // Member removed from the workspace in Digiads ID → loses EcomDash access to that organisation
  const temp = await as("nhanvien@hoasen.vn", "org_hoasen");
  check((await temp.json<any[]>("/shops")).length === 1, "Nhân viên đăng nhập lại: còn 1 shop");
  await mockPost("/__mock/digiads/event", { type: "org.member_removed", data: { org_id: "org_hoasen", sub: "usr_hoasen_staff" } });
  check((await temp.json<any[]>("/shops")).length === 0, "Webhook org.member_removed: nhân viên mất quyền xem shop Hoa Sen");
  // restore the demo: back into the workspace, shop granted again
  await mockPost("/__mock/digiads/event", { type: "org.member_added", data: { org_id: "org_hoasen", sub: "usr_hoasen_staff", role: "member" } });
  const homeShop = all.find((x) => x.name.includes("Home"))!;
  const staffRow = (await owner.json<any>(`/orgs/${homeShop.organizationId}/members`)).members.find((m: any) => m.email === "nhanvien@hoasen.vn");
  await owner.call(`/orgs/${homeShop.organizationId}/members/${staffRow?.userId}`, { method: "PATCH", body: JSON.stringify({ shopIds: [homeShop.id] }) });

  // Admin suspends the user in Digiads ID → back-channel logout (sub) ends every EcomDash session
  await mockPost("/__mock/digiads/suspend", { sub: "usr_hoasen_staff" });
  check((await temp.call("/me")).status === 401 && (await member.call("/me")).status === 401, "Back-channel logout: mọi phiên của người bị khoá kết thúc");

  // RP-initiated logout returns the Digiads ID logout URL (single sign-out)
  const lo = await (await mod.call("/auth/logout", { method: "POST" })).json();
  check(typeof lo.logoutUrl === "string" && lo.logoutUrl.includes("/logout?") && lo.logoutUrl.includes("id_token_hint="), "Đăng xuất trả về URL đăng xuất Digiads ID (kèm id_token_hint)");

  console.log(failures ? `\n${failures} kiểm tra thất bại` : "\nTất cả kiểm tra quyền đều đạt");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error("✗", e.message);
  process.exit(1);
});
