"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { API_URL, apiFetch } from "@/lib/api";
import { DEMO } from "@/lib/auth-mode";
import { AuthShell } from "@/components/AuthShell";

const NOTICE: Record<string, string> = {
  app_store: "Đã nhận uỷ quyền TikTok Shop từ Seller Center. Đăng nhập bằng Digiads ID để xem số liệu, hoặc chờ DigiAds gắn shop vào tài khoản của bạn.",
  logged_out: "Bạn đã đăng xuất.",
};

/** Sign-in goes through Digiads ID — the shared DigiAds account (docs/architecture/12 §6). */
const startUrl = (p: Record<string, string | undefined>) => {
  const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]);
  return `${API_URL}/api/auth/digiads/start${q.size ? `?${q}` : ""}`;
};

function LoginInner() {
  const params = useSearchParams();
  const [demo, setDemo] = useState<{ email: string; role: string }[]>([]);
  const next = params.get("next") ?? undefined;
  const error = params.get("error");

  useEffect(() => {
    if (DEMO) apiFetch<typeof demo>("/auth/demo-accounts").then(setDemo).catch(() => setDemo([]));
  }, []);

  return (
    <AuthShell>
      <h1 className="text-lg font-semibold text-gray-900">Đăng nhập</h1>
      {params.get("notice") && <p className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-[13px] text-blue-800">{NOTICE[params.get("notice")!] ?? params.get("notice")}</p>}
      {error && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</p>}
      <a id="login-digiads" href={startUrl({ returnTo: next })} className="mt-4 flex items-center justify-center gap-2 rounded-lg bg-[#0b1b3f] px-4 py-3 text-sm font-semibold text-white hover:bg-black">
        <span aria-hidden className="grid h-5 w-5 place-items-center rounded bg-primary-500 text-[11px] font-bold">D</span>
        Đăng nhập bằng Digiads ID
      </a>
      <ul className="mt-3 grid gap-1 text-xs text-gray-500">
        <li>• Một tài khoản cho mọi dịch vụ DigiAds: email (mã OTP), passkey, Google, Facebook hoặc TikTok.</li>
        <li>• Lần đầu dùng sẽ tự tạo tài khoản. Dùng EcomDash cho doanh nghiệp: chọn workspace khi đăng nhập.</li>
        <li>• Sau khi vào, bạn gắn TikTok Shop và TikTok Ads để số liệu đổ về.</li>
      </ul>
      {demo.length > 0 && (
        <div className="mt-5 border-t border-gray-100 pt-4">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">Tài khoản demo (Digiads ID giả lập)</div>
          <div className="grid gap-1.5">
            {demo.map((a) => (
              <a key={a.email} href={startUrl({ login_hint: a.email, returnTo: next })} className="flex items-center justify-between rounded-lg border border-gray-200 px-3 py-2 text-left text-[13px] hover:bg-gray-50">
                <span><b className="text-gray-800">{a.role}</b><br /><span className="text-gray-500">{a.email}</span></span>
                <span className="text-primary-600">Vào →</span>
              </a>
            ))}
          </div>
        </div>
      )}
    </AuthShell>
  );
}

export default function LoginPage() {
  return <Suspense><LoginInner /></Suspense>;
}
