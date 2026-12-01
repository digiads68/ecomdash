"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MembersDto } from "@ecomdash/shared";
import { Badge, ErrorBox, Loading, Notice, PageHeader, Panel, TableWrap, Td, Th } from "@/components/ui";
import { apiFetch, useApi, useCurrentOrgId, useMe } from "@/lib/api";
import { formatDateTime } from "@/lib/format";

const ROLE: Record<string, string> = { OWNER: "Chủ", ADMIN: "Quản trị", MEMBER: "Thành viên" };

/**
 * Members of the current client organisation (12 §6). Who belongs to the workspace and their role are managed in
 * Digiads ID; here the owner/admin only chooses which shops each member may see.
 */
export default function MembersPage() {
  const orgId = useCurrentOrgId();
  const me = useMe();
  const qc = useQueryClient();
  const m = useApi<MembersDto>(`/orgs/${orgId}/members`, {}, { shop: false, enabled: !!orgId });
  const [msg, setMsg] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/orgs/") });
  const orgName = me.data?.organizations.find((o) => o.id === orgId)?.name;
  const toggleShop = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const setShops = async (userId: string, shopIds: string[]) => {
    setMsg(null);
    try {
      await apiFetch(`/orgs/${orgId}/members/${userId}`, { method: "PATCH", body: JSON.stringify({ shopIds }) });
      refresh();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  return (
    <>
      <PageHeader title="Cài đặt · Thành viên" subtitle={`Ai trong ${orgName ?? "tổ chức"} được xem shop nào`} />
      {m.error && <ErrorBox error={m.error} />}
      {!m.data && !m.error && <Loading />}
      {msg && <Notice tone="red" title="Không lưu được">{msg}</Notice>}
      {m.data && (
        <>
          <Notice tone="blue" title={m.data.personal ? "Bạn đang dùng EcomDash với tài khoản cá nhân" : "Mời thành viên và đổi vai trò ở Digiads ID"}>
            {m.data.personal
              ? "Muốn cho nhân viên cùng xem, hãy tạo workspace ở Digiads ID, mời họ vào, rồi đăng nhập EcomDash và chọn workspace đó."
              : "Người được mời vào workspace ở Digiads ID sẽ xuất hiện ở đây sau lần đăng nhập EcomDash đầu tiên. Chủ và Quản trị xem mọi shop; Thành viên chỉ xem các shop được chọn bên dưới."}
            {" "}<a href={m.data.manageUrl} target="_blank" rel="noreferrer" className="font-medium text-primary-700 underline">Mở workspace ở Digiads ID ↗</a>
          </Notice>
          <Panel title="Thành viên">
            <TableWrap>
              <thead><tr><Th>Người dùng</Th><Th>Vai trò (Digiads ID)</Th><Th>Shop được xem</Th><Th>Đăng nhập cuối</Th></tr></thead>
              <tbody>{m.data.members.map((u) => (
                <tr key={u.userId}>
                  <Td>{u.name ?? "—"}<div className="text-xs text-gray-500">{u.email ?? "—"}</div></Td>
                  <Td><Badge tone={u.role === "MEMBER" ? "gray" : "blue"}>{ROLE[u.role]}</Badge></Td>
                  <Td className="whitespace-normal">
                    {u.role === "MEMBER" ? (
                      <div className="flex flex-wrap gap-1.5">
                        {m.data!.shops.map((s) => (
                          <label key={s.id} className="flex items-center gap-1 rounded-full border border-gray-200 px-2 py-0.5 text-xs">
                            <input type="checkbox" checked={u.shopIds.includes(s.id)} onChange={() => setShops(u.userId, toggleShop(u.shopIds, s.id))} />
                            {s.name}
                          </label>
                        ))}
                        {!u.shopIds.length && <span className="text-xs text-amber-700">Chưa được xem shop nào</span>}
                      </div>
                    ) : <span className="text-xs text-gray-500">Tất cả shop</span>}
                  </Td>
                  <Td>{formatDateTime(u.lastLoginAt)}</Td>
                </tr>
              ))}</tbody>
            </TableWrap>
          </Panel>
        </>
      )}
    </>
  );
}
