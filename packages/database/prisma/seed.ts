import { PrismaClient } from "@prisma/client";

/**
 * DigiAds staff accounts only (docs/architecture/12 §2, §6). Nobody has a password here: people sign in with
 * Digiads ID, and the first login with a verified email equal to one below links the account (`digiadsSub`).
 * Client organisations come from Digiads ID workspaces (first login) or are created by a DigiAds admin.
 */
const prisma = new PrismaClient();

async function main() {
  const production = process.env.NODE_ENV === "production" && process.env.DEMO_MODE !== "true";
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || (production ? "" : "admin@digiads.vn")).trim().toLowerCase();
  if (!adminEmail) throw new Error("Set SEED_ADMIN_EMAIL — the Digiads ID email of the first DigiAds super admin");

  const staff = [
    { email: adminEmail, name: "Quản trị DigiAds", platformRole: "SUPER_ADMIN" as const },
    ...(production ? [] : [{ email: "mod@digiads.vn", name: "Mod DigiAds", platformRole: "MOD" as const }]),
  ];
  for (const s of staff) {
    const existing = await prisma.user.findUnique({ where: { email: s.email } });
    if (existing) {
      if (existing.platformRole !== s.platformRole) await prisma.user.update({ where: { id: existing.id }, data: { platformRole: s.platformRole } });
      console.log(`  ${s.email} exists (${s.platformRole})`);
      continue;
    }
    await prisma.user.create({ data: { ...s, status: "INVITED" } });
    console.log(`  ${s.email} (${s.platformRole}) — đăng nhập bằng Digiads ID với email này`);
  }
  console.log("Seeded DigiAds staff accounts");
}

main().finally(() => prisma.$disconnect());
