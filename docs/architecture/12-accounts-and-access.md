# 12 — Tài khoản, phân quyền, gắn kết TikTok Shop + Ads, đồng bộ cùng khung

> Nguồn chuẩn cho: phân cấp tài khoản, ai xem/sửa được shop nào, luồng khách vào hệ thống, DigiAds gắn thay khách,
> vòng đồng bộ chung của shop và quảng cáo. Code: `apps/api/src/access/`, `auth/`, `connections/`, `admin/`, `orgs/`,
> `digiads/`, `sync/org-round.service.ts`; web: `/login`, `/onboarding`, `/admin/*`, `/settings/members|account|connections`.
> **Đăng nhập do Digiads ID đảm nhiệm** (§6) — nền tảng định danh dùng chung của DigiAds (`account.digiads.vn`).

## 1. Bối cảnh và giới hạn của TikTok

- **Không có đăng nhập bằng tài khoản TikTok Shop Partner (TSP)** cho hệ thống ngoài. Uỷ quyền "Partner" chỉ dành cho Affiliate
  Partner; token Partner không xem được shop của khách và không có API liệt kê shop của partner.
  DigiAds thấy shop vì **từng seller uỷ quyền app của DigiAds** → mỗi seller một token, liệt kê shop bằng
  `GET /authorization/202309/shops`. Vì vậy **TikTok Shop không phải cách đăng nhập** mà là kết nối dữ liệu; mọi người đăng nhập bằng **Digiads ID** (§6).
- Seller có thể uỷ quyền app ngay trong **Seller Center App Store** — callback **không có `state`** → hệ thống không biết của khách nào
  → lưu vào **kho uỷ quyền chưa gán**, DigiAds gán sau.
- **Chi phí quảng cáo không lấy được từ Shop API** (không có chi tiêu/chiến dịch/ROI, không có liên kết shop↔tài khoản QC). Shop API chỉ có
  dữ liệu để đối chiếu (§5.3). Chi phí QC luôn lấy từ TikTok for Business (Marketing API).
- TikTok for Business: token của **Business Center DigiAds** thấy các tài khoản quảng cáo khách chia sẻ vào BC (BC tổng) hoặc nằm trong BC con của DigiAds
  (`/oauth2/advertiser/get/`, `/bc/get/`, `/bc/asset/get/`). Khớp store↔shop qua `/gmv_max/store/list/`.

## 2. Phân cấp

```
Nền tảng DigiAds (User.platformRole)
  ├─ SUPER_ADMIN  mọi tổ chức, mọi shop; quản lý nhân viên (kể cả cấp Admin); gắn thay khách
  ├─ ADMIN        mọi tổ chức, mọi shop; mời Mod và giao shop cho Mod; gắn thay khách
  └─ MOD          chỉ xem các shop được giao (ShopAccess), có thể thuộc nhiều khách; không vào trang quản trị
Tổ chức khách = workspace Digiads ID (OrganizationMember.role ← vai trò workspace)
  ├─ OWNER        owner của workspace; mọi shop; giao shop cho thành viên; kết nối; gỡ kết nối
  ├─ ADMIN        admin của workspace; như OWNER trừ gỡ kết nối / xoá tổ chức
  └─ MEMBER       member/billing của workspace; chỉ xem các shop được giao (ShopAccess)
```

Quy tắc (hàm thuần `apps/api/src/access/access.ts`, test bảng quyền `access.spec.ts`):

| Hành động | SUPER_ADMIN / ADMIN | MOD | OWNER / ADMIN tổ chức | MEMBER |
|---|---|---|---|---|
| Xem shop | mọi shop đã gán khách | shop được giao | mọi shop của tổ chức | shop được giao |
| Sửa giá vốn, chi phí, cảnh báo, báo cáo, kết nối | ✓ | — | ✓ (tổ chức mình) | — |
| Quản lý thành viên | ✓ | — | ✓ | — |
| Gỡ kết nối TikTok | ✓ | — | chỉ OWNER | — |
| Trang `/admin/*` | ✓ | — | — | — |

- Mọi route theo shop dùng `getShopForUser(access, shopId, "view"|"edit")`: ngoài phạm vi → **404**, chỉ xem mà sửa → **403**.
- Route theo tổ chức nhận `orgId` (query) qua `resolveOrgId(access, orgId, mode)`; bỏ trống thì dùng tổ chức duy nhất của người dùng.
- `GET /shops` trả các shop xem được kèm `organizationName`, `canEdit` — web nhóm shop theo khách trong ô chọn shop.
- Job nền (báo cáo, cảnh báo) dùng `SYSTEM_ACCESS`.

## 3. Luồng vào hệ thống

### 3.1 Khách tự đăng ký — bắt buộc gắn hai nền tảng
```
/login ─"Đăng nhập bằng Digiads ID"─► GET /api/auth/digiads/start  (Authorization Code + PKCE S256)
  └► account.digiads.vn: email OTP / passkey / Google / Facebook / TikTok, chọn workspace (hoặc cá nhân)
  └► GET /api/auth/digiads/callback: kiểm state, iss, nonce, chữ ký JWKS
       sub mới          → User (digiadsSub); workspace mới → Organization (digiadsOrgId, tên = tên workspace, cảnh báo mẫu)
       workspace có sẵn → vào đúng tổ chức, vai trò theo vai trò workspace
       gói              → claim `ent` của product `ecomdash` → Organization.plan (giới hạn số shop)
       → cấp phiên EcomDash → /onboarding (nếu chưa gắn đủ) hoặc /dashboard
/onboarding (3 bước, quay lại được, có thanh tiến độ đồng bộ lần đầu)
  1. TikTok Shop  "Kết nối TikTok Shop" (Seller Center) → shop + token                     [bắt buộc]
  2. TikTok Ads   "Kết nối TikTok for Business" → advertiser + khớp store↔shop            [bắt buộc]
                  hoặc "Tôi không chạy quảng cáo TikTok" → Organization.adsMode = NONE
  3. Workspace & gói (xem, quản lý ở Digiads ID) → POST /connections/orgs/:id/onboarded
```
- Trạng thái gắn kết tính sẵn (`orgLinkStatus`): `shopLinked`, `adsLinked`, `adsMode`, `storeLinksComplete`, `ready = shopLinked && (adsLinked || adsMode=NONE)`.
- Khi `!ready`, các trang dữ liệu của khách hiển thị thẻ **"Hoàn tất kết nối"** thay vì số liệu thiếu một nửa (doanh thu có mà QC chưa có làm ROAS/lãi ròng sai).
- Hệ thống **nhớ cả hai kết nối**: `SellerAuthorization` (token Shop, tự làm mới dưới advisory lock) và `AdsAuthorization` (token Marketing API, không hết hạn theo thời gian).

### 3.2 DigiAds gắn thay khách
Nguồn quyền DigiAds đang có:
- **Shop**: mọi uỷ quyền app nhận được. Không có `state` (App Store) → `SellerAuthorization.organizationId = null`, `source = APP_STORE`.
- **Ads**: kết nối **Business Center DigiAds** ở `/admin/agency` (OAuth TikTok for Business, `state intent=agency`) → `AdsAuthorization.kind = AGENCY_BC`,
  advertiser mới vào kho (`organizationId = null`).

Thao tác (Super admin / Admin):
- `/admin/clients` → **Tạo khách hàng** (tên + email Digiads ID của chủ → `pendingOwnerEmail`) khi khách chưa từng dùng EcomDash. Chủ shop đăng nhập Digiads ID lần đầu với email đó (đã xác minh), là **owner** của một workspace chưa gắn → workspace được gắn vào khách này (`digiadsOrgId`), không tạo tổ chức mới.
- `/admin/clients/[id]` → **Gắn kết thay khách**: chọn uỷ quyền shop / tài khoản QC trong kho → `POST /admin/orgs/:id/assign-seller|assign-advertiser`.
  Gán uỷ quyền seller là gán **cả uỷ quyền** (mọi shop của tài khoản seller đó). Gán advertiser xong hệ thống tải lại store và tự khớp store↔shop.
- **Link mời gắn kết** (`GET /admin/orgs/:id/connect-links`): link uỷ quyền TikTok Shop và TikTok Ads gắn sẵn `orgId` trong `state`, hiệu lực 7 ngày —
  khi DigiAds chưa có quyền, khách bấm link là vào thẳng tổ chức (`source = ADMIN_LINK`).
- `/admin/pool` gom mọi uỷ quyền chưa gán; tài khoản QC có store khớp shop của một khách được gợi ý sẵn khách đó.
- Gỡ về kho: `POST /admin/unassign {type: SELLER|ADVERTISER}` — dữ liệu giữ nguyên, khách không còn thấy; ShopAccess của shop đó bị xoá.
- **AuditLog** ghi mọi gắn/gỡ/mời: ai, lúc nào, tổ chức nào, đối tượng nào (`/admin/clients/[id]` → Nhật ký gắn kết).

Một tài khoản QC vừa do khách tự OAuth vừa thấy qua BC DigiAds: **một** `Advertiser` (unique `tiktokAdvertiserId`), nhiều nguồn token qua
bảng nối `AdvertiserAuthorization`. Đồng bộ chọn token ACTIVE theo thứ tự **CLIENT trước, AGENCY_BC sau** (`adsClientFor`); token khách hỏng thì tự rơi về token BC.
Advertiser đã thuộc khách A thì OAuth của khách B bỏ qua nó (báo "đã thuộc khách khác").

### 3.3 Thành viên và nhân viên
- Khách: mời người, đổi vai trò, xoá khỏi workspace làm ở **Digiads ID** (`account.digiads.vn/account/orgs/…`). Người được mời xuất hiện trong EcomDash
  ở lần đăng nhập đầu tiên (hoặc qua webhook `org.member_added` nếu đã từng đăng nhập). `/settings/members` (OWNER/ADMIN) chỉ còn việc của EcomDash:
  **chọn shop cho từng thành viên**.
- DigiAds: `/admin/staff` → thêm nhân viên theo **email Digiads ID** với vai trò Mod/Admin (Admin/Super admin chỉ Super admin cấp); tài khoản ở trạng thái
  "chờ đăng nhập" cho tới lần đăng nhập Digiads ID đầu tiên với email đã xác minh. Giao shop cho Mod (shop của nhiều khách); khoá chỉ chặn EcomDash.

## 4. Đồng bộ cùng khung (shop + quảng cáo)

- **Vòng đồng bộ theo tổ chức** (`org.round`, `OrgRoundService`): lần lượt `orders → returns` của mọi shop, rồi `ads.reports` (kéo lại 7 ngày) của mọi advertiser,
  trong cùng một job, cùng lịch (15 phút × `SYNC_INTERVAL_FACTOR`). Sản phẩm, đối soát, analytics, chiến dịch chạy lịch riêng chậm hơn.
  Backfill xong một shop thì xếp ngay một vòng để có mốc chung đầu tiên.
- Mỗi vòng ghi `SyncRound { startedAt, finishedAt, shopOk, adsOk, shopSyncedTo, adsSyncedTo, error }`.
- `GET /sync/watermark?orgId` → mốc chung. Thanh trên cùng hiển thị **một** dòng "Số liệu đến HH:mm (shop + QC)" = mốc sớm hơn của hai nguồn;
  QC trễ hơn 20 phút → nhãn vàng "Quảng cáo trễ N phút" và thông báo trên Dashboard "ROAS và lãi ròng hôm nay sẽ còn thay đổi".
- Khung thời gian: đơn gom theo ngày đặt trong múi giờ shop; QC theo `stat_time_day` trong múi giờ tài khoản QC. Khác múi giờ → cảnh báo ở trang Kết nối, không dịch số.
- Kiểm thử: `MOCK_ADS_DELAY_MIN=45` cho Ads API của mock trễ 45 phút.

## 5. Dữ liệu quảng cáo phía TikTok Shop — chỉ để đối chiếu

| Dữ liệu | Nguồn | Lưu | Dùng |
|---|---|---|---|
| `gmv_max_ad_fee_amount` (phí GMV Max trừ vào tiền đơn khi bật tự trả) | finance 202501 order transactions — cấp giao dịch, hoặc trong `fee_tax_breakdown.fee` (không cộng cả hai) | `OrderSettlement.gmvMaxAdFee` | **loại khỏi phí sàn / phí khác** (P&L dùng `settlementAmount + gmvMaxAdFee`); kiểm tra chéo với chi tiêu GMV Max từ Ads API trên các ngày đã đối soát (> 14 ngày) |
| `affiliate_ads_commission_amount` | như trên | `OrderSettlement.affiliateAdsCommission` (vẫn tính trong hoa hồng affiliate) | hiển thị |
| Điều chỉnh `GMV_PAYMENT_FOR_ADS` (QC trả bằng số dư shop) | dòng `type=ADJUSTMENT` trong statement transactions | `StatementAdjustment` | "QC trừ vào số dư shop" — không cộng vào phí khác, không cộng vào chi phí QC |
| Tỉ lệ doanh thu `GMV_MAX` / `NON_GMV_MAX` | `/analytics/202509/shop/performance` → `gmv_breakdowns` | `ShopDailyStat.gmvMaxRevenueShare` | "x% doanh thu đến từ GMV Max" |

`PnlSummaryDto.dataQuality` trả `shopGmvMaxAdFee`, `adsPaidFromBalance`, `gmvMaxFeeGap`, `gmvMaxRevenueShare`; Dashboard hiện thẻ "Đối chiếu quảng cáo phía TikTok Shop".
Hình dạng chính xác của các trường trên với shop VN là **[CHƯA XÁC MINH]** — xem `09-go-live-checklist.md`.

## 6. Đăng nhập bằng Digiads ID (OpenID Connect)

Digiads ID là nền tảng định danh + gói dịch vụ dùng chung của mọi dịch vụ DigiAds (OpenID Provider chuẩn, issuer `https://account.digiads.vn`).
EcomDash là **app con (relying party)**, client kiểu `confidential` có backend. Tài liệu gốc: Digiads ID `docs/integration.md`, `docs/onboarding.md`.

**Chia việc**

| Digiads ID giữ (nguồn sự thật) | EcomDash giữ |
|---|---|
| Người dùng (`sub` = `usr_…`), email, đăng nhập (OTP, passkey, Google/Facebook/TikTok), xoá tài khoản | Bản chiếu `User` (khoá `digiadsSub`), phiên EcomDash |
| Workspace (`org_…`), thành viên, vai trò `owner/admin/billing/member`, lời mời | `Organization` (khoá `digiadsOrgId`), `OrganizationMember` (vai trò ánh xạ), **ShopAccess** |
| Gói/entitlement của product `ecomdash`, dùng thử, (sau này) thanh toán VietQR | `Organization.plan` + snapshot `ent*` → giới hạn số shop |
| — | Vai trò DigiAds (SUPER_ADMIN/ADMIN/MOD), kết nối TikTok, toàn bộ dữ liệu bán hàng/quảng cáo |

**Luồng** (`apps/api/src/digiads/`, `auth/auth.controller.ts`)
- `GET /api/auth/digiads/start[?returnTo&prompt=select_account&login_hint]` → cookie tạm `ecomdash_oidc` (JWT 10 phút: state, nonce, PKCE verifier) → `/authorize`
  với `scope=openid profile email org entitlements`, `code_challenge_method=S256`.
- `GET /api/auth/digiads/callback` → kiểm `state`, `iss`; đổi code ở `/token` (`client_secret_basic`); verify ID token (ES256, JWKS, `iss`, `aud`, `nonce`) và
  access token (`typ=at+jwt`); `syncLogin` (`digiads.sync.ts`): user theo `sub` (lần đầu liên kết user có sẵn theo **email đã xác minh** — nhân viên DigiAds, admin seed),
  tổ chức theo `org_id` (không có `org_id` → workspace cá nhân khoá `usr_…`, trừ nhân viên DigiAds), gán vai trò, áp entitlement → `Session` (lưu `digiadsSid`, `idToken`, `currentOrgId`).
- Vai trò: `owner→OWNER`, `admin→ADMIN`, `billing/member→MEMBER`. "Đổi workspace" = đăng nhập lại với `prompt=select_account`.
- Gói: `DIGIADS_PLAN_MAP` (mặc định `ecomdash-free:STARTER, ecomdash-pro:PRO, ecomdash-enterprise:ENTERPRISE`) → `PLAN_LIMITS` (1 / 5 / không giới hạn shop).
  Trạng thái `past_due` vẫn giữ gói (ân hạn), `none`/`expired` → STARTER. Kiểm tính năng theo `features`, không theo tên gói.
- **Webhook** `POST /api/webhooks/digiads` (Standard Webhooks, HMAC `DIGIADS_WEBHOOK_SECRET`, lệch giờ ≤ 5 phút, chống trùng theo `webhook-id` 7 ngày qua Redis):
  `user.updated` → tên/ảnh/email; `user.deleted` → **ẩn danh** user, xoá phiên, membership, ShopAccess (Luật BVDLCN); `org.updated` → tên;
  `org.member_added|updated` → vai trò (người đã từng đăng nhập); `org.member_removed` → xoá membership + ShopAccess trong tổ chức đó;
  `entitlements.updated` → gọi `GET /v1/entitlements?subject=&product=ecomdash` bằng token dịch vụ (`client_credentials`, scope `entitlements:read orgs:read`).
- **Đăng xuất**: `POST /api/auth/logout` xoá phiên EcomDash và trả `logoutUrl` = `/logout?client_id&id_token_hint&post_logout_redirect_uri={APP_URL}/login`
  (đăng xuất toàn hệ). **Back-Channel Logout** `POST /api/auth/digiads/backchannel-logout` (`logout_token`, `typ=logout+jwt`): có `sid` → huỷ phiên đó; chỉ `sub` → huỷ mọi phiên.
- Phiên EcomDash: cookie `ecomdash_session` (httpOnly, SameSite=Lax, Secure khi https), DB lưu SHA-256, `SESSION_DAYS` (30). EcomDash không giữ refresh token của
  người dùng; thay đổi quyền đến qua webhook/back-channel. Script có thể gửi `Authorization: Bearer <token phiên>`.
- Web: `middleware.ts` chuyển về `/login` khi không có cookie; `fetch` dùng `credentials: "include"`; 401 → `/login?next=…`. **Production chạy web và API trên cùng domain** `ecomdash.digiads.vn` (API ở `/api`, xem `docs/deploy-production.md`).
- Không còn: mật khẩu EcomDash, "Đăng nhập bằng TikTok Shop", lời mời/`/invite`, Stripe. Migration `20261201000000_digiads_id` xoá các phiên cũ.

**Cấu hình** (`.env`): `DIGIADS_ISSUER`, `DIGIADS_CLIENT_ID`, `DIGIADS_CLIENT_SECRET`, `DIGIADS_WEBHOOK_SECRET`, `DIGIADS_PRODUCT=ecomdash`, `DIGIADS_PLAN_MAP`,
`DIGIADS_REDIRECT_URI` (mặc định `${API_PUBLIC_URL}/api/auth/digiads/callback`), `DIGIADS_INTERNAL_URL` (gọi issuer từ server khi khác URL trình duyệt, ví dụ Docker).
Đăng ký client với quản trị Digiads ID: `docs/digiads-id-registration.md`.

**Seed**: `admin@digiads.vn` (SUPER_ADMIN) và `mod@digiads.vn` (MOD) chỉ là email chờ đăng nhập Digiads ID; production chỉ tạo Super admin từ `SEED_ADMIN_EMAIL` (bắt buộc).
`DEMO_MODE=true`: khoá dự phòng, phím tắt tài khoản demo trên `/login`. Production + `DEMO_MODE=true` → API từ chối khởi động.

## 7. Dữ liệu (migration `20261122000000_accounts_access`, `20261201000000_digiads_id`)

- `User`: `digiadsSub?` unique, `email?` unique (chỉ hiển thị), `platformRole?`, `status` (ACTIVE|INVITED = chờ đăng nhập|DISABLED), `lastLoginAt`.
- `Organization`: `digiadsOrgId?` unique (`org_…` hoặc `usr_…` cá nhân), `pendingOwnerEmail?`, `plan` + `entPlan/entStatus/entFeatures/entUntil/entSyncedAt`, `adsMode` (TIKTOK|NONE), `onboardedAt?`, `createdById?`. `OrganizationMember.role`: OWNER|ADMIN|MEMBER (VIEWER cũ → MEMBER).
- `Session`: `digiadsSid?`, `idToken?`, `currentOrgId?`.
- Mới: `ShopAccess`, `Session`, `AuditLog`, `SyncRound`, `StatementAdjustment`, `AdvertiserAuthorization`.
- `SellerAuthorization.organizationId?`, `openId` unique, `source`; `Shop.organizationId?`, `tiktokShopId` unique; `AdsAuthorization.organizationId?`, `kind`, `bcId?`, `label?`;
  `Advertiser.organizationId?`, `tiktokAdvertiserId` unique; `SyncState.organizationId?`.
- `OrderSettlement.gmvMaxAdFee`, `affiliateAdsCommission`; `ShopDailyStat.gmvMaxRevenueShare`.

## 8. Mock và kịch bản demo

`apps/mock-tiktok`: ba seller với token riêng (`open_id` khác nhau, token seller A gọi shop seller B → `101000`):
"Công ty TNHH Mỹ Phẩm Hoa Sen" (2 shop), "Thời Trang Mây" (1), "Đồ Chơi Bin" (1). Trang uỷ quyền giả có ô chọn tài khoản;
`/__mock/app-store-authorize?seller=…` mô phỏng uỷ quyền từ App Store (không `state`). Ads: mỗi seller tài khoản riêng; "Business Center: DigiAds (agency)"
thấy 3 tài khoản (Hoa Sen Beauty chia sẻ vào BC, Mây và Bin nằm trong BC DigiAds). Thời Trang Mây bật tự trả GMV Max từ tiền đơn; Hoa Sen Beauty trả một phần QC bằng số dư shop.

**Digiads ID giả** (`apps/mock-tiktok/src/digiads.ts`, issuer `http://localhost:4010/digiads`, client `ecomdash-dev`): discovery, JWKS ES256, `/authorize`
(PKCE S256 bắt buộc, trang chọn tài khoản + workspace; `mock_user`/`mock_org` duyệt ngay cho script), `/token`, `/logout` + back-channel, `/v1/entitlements`,
`/__mock/digiads/plan|event|suspend` để bắn webhook. Người dùng demo: `admin@digiads.vn`, `mod@digiads.vn` (cá nhân); `owner@hoasen.vn` + `nhanvien@hoasen.vn`
(workspace Mỹ Phẩm Hoa Sen, gói Pro); `owner@thoitrangmay.vn` (Thời Trang Mây, dùng thử Pro); `owner@dochoibin.vn` (Đồ Chơi Bin, Free).
Muốn thử với Digiads ID thật chạy local: `DIGIADS_ISSUER=http://localhost:8787` và client tạo bằng Admin API của Digiads ID.

`pnpm demo:connect` (`scripts/demo-connect.ts`) dựng qua đúng các endpoint thật, mọi người đăng nhập Digiads ID:
- **Hoa Sen**: chủ đăng nhập (workspace Hoa Sen) → gắn TikTok Shop + TikTok Ads → nhân viên (member workspace) đăng nhập → chủ giao shop Home.
- **Thời Trang Mây**: uỷ quyền từ App Store (vào kho) → admin kết nối BC DigiAds → tạo khách cho `owner@thoitrangmay.vn` → gắn thay shop + tài khoản QC →
  chủ đăng nhập Digiads ID → workspace gắn vào khách sẵn có.
- **Đồ Chơi Bin**: chủ đăng nhập (gói Free, 1 shop) → chỉ gắn Shop, chưa gắn Ads → thấy "Hoàn tất kết nối".
- **Mod** được giao Hoa Sen Beauty + Thời Trang Mây.

Kiểm chứng end-to-end: `pnpm check:access` (ma trận quyền, nhật ký gắn thay, hai nguồn token, mốc đồng bộ chung, đối chiếu GMV Max, gắn workspace, entitlement, webhook, back-channel, đăng xuất).
