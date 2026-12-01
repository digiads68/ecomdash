"use client";

import { Fragment, useState } from "react";
import { Badge, Button, Notice, PageHeader, Panel } from "@/components/ui";
import { apiFetch, digiadsLoginUrl, logout, useCurrentOrgId, useMe } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

const ROLE: Record<string, string> = { SUPER_ADMIN: "Super admin DigiAds", ADMIN: "Admin DigiAds", MOD: "Mod DigiAds", OWNER: "Chủ", MEMBER: "Thành viên" };
const STATUS: Record<string, [string, "green" | "amber" | "red" | "gray" | "blue"]> = {
  active: ["Đang dùng", "green"], trialing: ["Dùng thử", "blue"], past_due: ["Quá hạn — đang ân hạn", "amber"], free: ["Miễn phí", "gray"], none: ["Chưa có gói", "gray"], expired: ["Hết hạn", "red"],
};

/**
 * The account itself lives in Digiads ID (account.digiads.vn): profile, email, passkeys, linked logins, devices,
 * workspaces and plans. EcomDash shows what it uses and its own sessions (12 §6).
 */
export default function AccountPage() {
  const me = useMe();
  const orgId = useCurrentOrgId();
  const [msg, setMsg] = useState<string | null>(null);
  const u = me.data?.user;
  const current = me.data?.organizations.find((o) => o.id === orgId);
  const accountUrl = me.data?.accountUrl;

  return (
    <>
      <PageHeader title="Cài đặt · Tài khoản" subtitle="Bạn đăng nhập EcomDash bằng Digiads ID — một tài khoản cho mọi dịch vụ DigiAds" />
      <div className="grid gap-3.5 lg:grid-cols-2">
        <Panel title="Tài khoản Digiads ID">
          <dl className="grid grid-cols-[140px_1fr] gap-y-2 text-sm">
            <dt className="text-gray-500">Họ tên</dt><dd>{u?.name ?? "—"}</dd>
            <dt className="text-gray-500">Email</dt><dd>{u?.email ?? <span className="text-gray-400">chưa có</span>}</dd>
            {me.data?.platformRole && <><dt className="text-gray-500">Vai trò DigiAds</dt><dd>{ROLE[me.data.platformRole]}</dd></>}
            {me.data?.organizations.map((o) => (
              <Fragment key={o.id}><dt className="text-gray-500">{o.name}</dt><dd>{o.role === "ADMIN" ? "Quản trị" : ROLE[o.role ?? ""] ?? "Được giao shop"}{o.personal && <span className="text-gray-400"> · cá nhân</span>}</dd></Fragment>
            ))}
          </dl>
          <p className="mt-3 text-xs text-gray-500">Đổi tên, email, passkey, tài khoản Google/Facebook/TikTok liên kết, thiết bị đăng nhập và xoá tài khoản: làm ở Digiads ID. Thay đổi tự cập nhật sang EcomDash.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {accountUrl && <a href={accountUrl} target="_blank" rel="noreferrer" className="rounded-lg bg-primary-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-600">Quản lý tài khoản Digiads ID ↗</a>}
            <a href={digiadsLoginUrl({ prompt: "select_account", returnTo: "/settings/account" })} className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50">Đổi workspace</a>
          </div>
        </Panel>
        <Panel title="Gói dịch vụ" hint={current ? current.name : undefined}>
          {!current && <p className="text-sm text-gray-500">{me.data?.platformRole ? "Nhân viên DigiAds không cần gói riêng." : "Chọn một shop để xem gói của workspace."}</p>}
          {current && (
            <dl className="grid grid-cols-[140px_1fr] gap-y-2 text-sm">
              <dt className="text-gray-500">Gói</dt><dd>{current.plan.entPlan ?? "Miễn phí"} <Badge tone={STATUS[current.plan.entStatus ?? "none"]?.[1] ?? "gray"}>{STATUS[current.plan.entStatus ?? "none"]?.[0] ?? current.plan.entStatus}</Badge></dd>
              <dt className="text-gray-500">Số shop tối đa</dt><dd>{current.plan.maxShops ?? "Không giới hạn"}</dd>
              {current.plan.until && <><dt className="text-gray-500">Hiệu lực đến</dt><dd>{formatDateTime(current.plan.until)}</dd></>}
            </dl>
          )}
          <p className="mt-3 text-xs text-gray-500">Gói, dùng thử và thanh toán quản lý ở Digiads ID (Gói dịch vụ). Gói của workspace dùng chung cho mọi thành viên.</p>
          {accountUrl && current && <a href={`${accountUrl}/account/plans`} target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm text-primary-600 hover:underline">Xem / nâng gói ở Digiads ID ↗</a>}
        </Panel>
        <Panel title="Phiên đăng nhập EcomDash">
          <p className="text-sm text-gray-500">Đăng xuất ở đây sẽ đăng xuất cả Digiads ID và các ứng dụng DigiAds khác trên trình duyệt này.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={async () => { const r = await apiFetch<{ revoked: number }>("/auth/sessions/revoke-others", { method: "POST" }); setMsg(`Đã đăng xuất ${r.revoked} phiên EcomDash khác.`); }}>Đăng xuất các thiết bị khác</Button>
            <Button onClick={logout}>Đăng xuất</Button>
          </div>
          {msg && <div className="mt-3"><Notice tone="blue" title="Xong">{msg}</Notice></div>}
        </Panel>
      </div>
    </>
  );
}
