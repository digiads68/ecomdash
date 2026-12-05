# Triển khai EcomDash production — ecomdash.digiads.vn

## 1. Cloudflare hết hay cần server riêng?

**Cần một server riêng (VM) cho EcomDash; Cloudflare đứng phía trước** (DNS, HTTPS, WAF, Tunnel, sao lưu lên R2).

| Thành phần | Chạy được trên Cloudflare Workers? | Lý do |
|---|---|---|
| API NestJS + worker đồng bộ (BullMQ) | **Không** | Worker đồng bộ chạy liên tục, giữ kết nối Redis, job backfill vài phút; Workers giới hạn thời gian/CPU mỗi request và không giữ tiến trình nền |
| Database | Không hợp D1 | Schema Prisma/Postgres (Decimal, mảng, SQL thô cho P&L), dữ liệu đơn hàng lớn hơn nhiều so với Digiads ID |
| Redis (hàng đợi) | Không có Redis trên Cloudflare | Upstash có Redis nhưng BullMQ gửi lệnh liên tục → tốn phí theo request |
| Web Next.js | Có thể (next-on-pages) | Không đáng tách: cùng server với API thì một domain, một cookie, đơn giản |

Khác với **Digiads ID** (nhẹ, chỉ đăng nhập → hợp Cloudflare), EcomDash là **dịch vụ con xử lý dữ liệu nặng** — đúng loại việc tài liệu kiến trúc Digiads ID
(mục 3.2) đề xuất đặt lên VM: *"Chạy backend của một dịch vụ con cần server truyền thống"*.

**Đề xuất:** dùng **VM Azure 2 core / 4 GB** sẵn có (hoặc VM tương đương ~4 GB RAM, Ubuntu 22.04/24.04, ≥ 40 GB đĩa SSD), chạy toàn bộ bằng Docker:
`postgres` + `redis` + `api` (gồm worker) + `web` + `cloudflared`. Ước tính RAM: Postgres ~0,8 GB, Redis ~0,2 GB, API+worker ~0,6 GB, web ~0,3 GB → dư cho vài chục shop.
Khi lớn hơn: chuyển Postgres sang dịch vụ quản lý (Azure Database for PostgreSQL / Neon) chỉ bằng đổi `DATABASE_URL`.

## 2. Sơ đồ

```
Người dùng ── https://ecomdash.digiads.vn ──► Cloudflare (DNS, TLS, WAF)
                                                │  Cloudflare Tunnel (không mở cổng trên VM)
                                                ▼
                          VM ── cloudflared ──┬─ /api/*  → api:4000  (NestJS + worker đồng bộ)
                                              └─ /*      → web:3000  (Next.js)
                                api ── postgres:5432 (volume pg_data)   api ── redis:6379 (hàng đợi BullMQ)
                                api ──► account.digiads.vn (Digiads ID), open-api.tiktokglobalshop.com, business-api.tiktok.com
```
Một domain duy nhất: cookie đăng nhập `ecomdash_session` và mọi URL callback đều nằm trên `ecomdash.digiads.vn`, không cần CORS.

## 3. Các bước dựng (một lần)

1. **VM**: cài Docker Engine + Compose plugin. Không cần mở cổng 80/443 (tunnel đi ra ngoài).
2. **Cloudflare Tunnel** (Zero Trust → Networks → Tunnels → Create, loại *Cloudflared*): đặt tên `ecomdash`, chép **token** vào `CLOUDFLARE_TUNNEL_TOKEN`.
   Ở tab *Public Hostname* thêm 2 dòng theo thứ tự:
   - `ecomdash.digiads.vn`, Path `api/*` → Service `http://api:4000`
   - `ecomdash.digiads.vn`, Path để trống → Service `http://web:3000`
3. **Mã nguồn**: `git clone` repo vào VM, đặt file `.env.real` (đã điền) ở thư mục gốc, `chmod 600 .env.real`.
4. **Chạy**: `docker compose -f docker-compose.prod.yml --env-file .env.real up -d --build`
   (lần đầu build ~5–10 phút; VM 4 GB đủ, nếu thiếu RAM khi build thì build image ở máy khác rồi đẩy lên registry).
5. Kiểm tra: `https://ecomdash.digiads.vn/api/health` trả `{"ok":true}`; mở `https://ecomdash.digiads.vn` → nút "Đăng nhập bằng Digiads ID".

Cập nhật phiên bản: `git pull && docker compose -f docker-compose.prod.yml --env-file .env.real up -d --build` (migration tự chạy trước khi API khởi động).

## 4. Khai báo ở các nền tảng

| Nơi | Khai báo |
|---|---|
| **Digiads ID** (quản trị cấp client, `docs/digiads-id-registration.md`) | redirect `https://ecomdash.digiads.vn/api/auth/digiads/callback` · post-logout `https://ecomdash.digiads.vn/login` · back-channel `https://ecomdash.digiads.vn/api/auth/digiads/backchannel-logout` · webhook `https://ecomdash.digiads.vn/api/webhooks/digiads` · product `ecomdash` |
| **TikTok Shop Partner Center** → app *Digiads_data* | Redirect URL `https://ecomdash.digiads.vn/api/connections/shop/callback` · Webhook URL `https://ecomdash.digiads.vn/api/webhooks/tiktok` |
| **TikTok for Business** → app *Data_Ads* | Advertiser redirect URL `https://ecomdash.digiads.vn/api/connections/ads/callback` (thêm bên cạnh `localhost:8100` đang có). Nếu bật *IP Allowlist* thì thêm IP ra Internet của VM |

## 5. TikTok Shop: app Custom đang ở chế độ Beta

App *Digiads_data* là **Custom · Connectors**, thị trường **Vietnam – Beta Testing**: tối đa **25 seller** uỷ quyền. Đủ cho giai đoạn thử thật.
Quy trình: chạy thật với vài seller → **Publish changes** → **App review** (nộp mô tả chức năng, video luồng uỷ quyền) → được duyệt mới vượt 25 seller.
Muốn seller tự cài từ **Seller Center App Store** (uỷ quyền không qua EcomDash, vào "kho chưa gán") thì cần **Upgrade to Public Type** — làm sau.

**Scope nên giữ** (chỉ đọc — EcomDash không sửa gì trên shop, ít scope thì duyệt nhanh hơn):

| Scope | ID | Dùng cho |
|---|---|---|
| Shop Authorized Information `seller.authorization.info` | 431812 | danh sách shop của seller |
| Order Information `seller.order.info` | 430276 | đơn hàng |
| Product Basic `seller.product.basic` | 430148 | sản phẩm, SKU (giá vốn) |
| Finance Information `seller.finance.info` | 430596 | đối soát, phí sàn, phí GMV Max |
| Return & Refund Basic `seller.return_refund.basic` | 431684 | hoàn / huỷ |
| TikTok Shop Analytics `data.shop_analytics.public.read` | 948484 | lượt xem, tỉ lệ doanh thu GMV Max |
| Fulfillment Basic `seller.fulfillment.basic` | 430340 | (giữ nếu API hoàn/huỷ đòi — kiểm khi chạy thật) |

**Nên bỏ** (ghi/xoá, không dùng): Product Modify, Product Delete & Recover, Global Product Modify/Delete, Promotion Modify, Package Split And Combine,
Update Delivery Status, Manage Seller Redeem Info Callback, Seller Growth Management, Shoppable Carousel, Product Image Translation, Product Optimization.
Có thể giữ để dùng sau (chỉ đọc): Account Health, Promotion Information, Global Shop Information. Đổi scope thì seller đã uỷ quyền phải uỷ quyền lại.

## 6. TikTok for Business: v1.3 và v2.0

Code đang gọi **Marketing API v1.3** (`TIKTOK_ADS_BASE_URL=…/open_api/v1.3`). TikTok đã có tài liệu **v2.0**; v1.3 vẫn hoạt động.
Việc chuyển v2.0 cần đối chiếu từng endpoint (campaign, report, GMV Max, BC) — làm như một bước riêng sau khi chạy thật được với v1.3.
Trong app *Data_Ads*: kiểm tab **Authorization** đã có quyền đọc Ads Management + Reporting (gồm GMV Max report) + Read Business Center; **Request Signing**
để tắt (code chưa ký request Ads).

## 7. Sao lưu và vận hành

- **Sao lưu Postgres** hằng ngày (cron trên VM):
  `docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U ecomdash -Fc ecomdash > .local/backups/ecomdash-$(date +%F).dump`
  rồi đẩy lên Cloudflare R2 (`rclone` / `aws s3 cp --endpoint-url`). Giữ 14 bản.
- **Khoá trong `.env.real`** (`ENCRYPTION_KEY`, `STATE_JWT_SECRET`, `PII_SALT`, mật khẩu DB/Redis): chép vào kho mật khẩu công ty. Mất `ENCRYPTION_KEY` = mọi khách phải uỷ quyền TikTok lại.
- **Theo dõi**: `docker compose -f docker-compose.prod.yml logs -f api`; Uptime Kuma (hoặc Cloudflare Health Check) gọi `/api/health`.
- Không bao giờ đặt `DEMO_MODE=true` trên production (API từ chối khởi động).
