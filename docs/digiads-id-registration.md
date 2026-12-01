# Phiếu đăng ký app EcomDash với Digiads ID

Gửi quản trị Digiads ID để cấp client **staging** và **production** (mẫu A10 trong Digiads ID `docs/onboarding.md`).
Thay `ecomdash.digiads.vn` / `api.ecomdash.digiads.vn` bằng domain thật khi triển khai.

| Mục | Giá trị |
|---|---|
| Tên app (hiển thị cho người dùng) | EcomDash — Dashboard TikTok Shop |
| Đơn vị phát triển, đầu mối kỹ thuật | DigiAds — (điền người phụ trách) |
| Loại app | Web có backend (NestJS API + Next.js) → client `confidential`, `client_secret_basic` |
| Nội bộ Digiads hay bên thứ ba | **Nội bộ** (bỏ màn đồng ý, nhận mọi sự kiện webhook) |
| `client_id` đề xuất | `ecomdash` (production), `ecomdash-staging` (staging) |
| Redirect URI | `https://api.ecomdash.digiads.vn/api/auth/digiads/callback` · staging: `https://api.ecomdash.staging.digiads.vn/api/auth/digiads/callback` |
| Post-logout redirect URI | `https://ecomdash.digiads.vn/login` · staging tương ứng |
| Back-channel logout URI | `https://api.ecomdash.digiads.vn/api/auth/digiads/backchannel-logout` |
| Webhook URL | `https://api.ecomdash.digiads.vn/api/webhooks/digiads` |
| Scope người dùng | `openid profile email org entitlements` — không cần `offline_access` (EcomDash không giữ refresh token) |
| Token dịch vụ (`client_credentials`) | Có: `entitlements:read orgs:read` (đọc gói khi nhận `entitlements.updated`) |
| Product | `ecomdash` — gắn client vào product này |
| Gói đề xuất | `ecomdash-free` (miễn phí, 1 shop, tính năng `dashboard`) · `ecomdash-pro` (5 shop; `dashboard, multi_shop, alerts, reports`; dùng thử 14 ngày) · `ecomdash-enterprise` (không giới hạn shop) — giá do DigiAds quyết |
| Dữ liệu cá nhân app lưu | `sub`, email, tên, ảnh đại diện, thời điểm đăng nhập; vai trò trong workspace; shop được giao. Nhận `user.deleted` → ẩn danh (xoá email/tên/ảnh/`sub`), xoá phiên, membership, quyền xem shop |

## Sau khi được cấp

1. Nhận `client_secret` và `webhook_secret` qua kênh an toàn; đặt vào biến môi trường của API (không commit):
   ```
   DIGIADS_ISSUER=https://account.digiads.vn
   DIGIADS_CLIENT_ID=ecomdash
   DIGIADS_CLIENT_SECRET=…
   DIGIADS_WEBHOOK_SECRET=whsec_…
   DIGIADS_PRODUCT=ecomdash
   ```
2. Gắn client vào product `ecomdash` và tạo các gói (Admin API `PUT /admin/v1/products/ecomdash`, `PUT /admin/v1/plans/{id}` của Digiads ID). Nếu đặt tên gói khác,
   sửa `DIGIADS_PLAN_MAP` (ví dụ `ecomdash-pro:PRO`).
3. Đặt `SEED_ADMIN_EMAIL` = email Digiads ID của Super admin DigiAds đầu tiên, chạy `pnpm db:seed`, rồi người đó đăng nhập EcomDash bằng Digiads ID.
4. Tự kiểm theo checklist A9 của Digiads ID; với EcomDash có sẵn `pnpm check:access` (chạy trên môi trường demo) làm mẫu.
