-- Sign-in moves to Digiads ID (docs/architecture/12 §6): password / TikTok-login sessions end here.
DELETE FROM "Session";

-- DropForeignKey
ALTER TABLE "Invitation" DROP CONSTRAINT "Invitation_organizationId_fkey";

-- DropIndex
DROP INDEX "User_tiktokOpenId_key";

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "digiadsOrgId" TEXT,
ADD COLUMN     "entFeatures" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "entPlan" TEXT,
ADD COLUMN     "entStatus" TEXT,
ADD COLUMN     "entSyncedAt" TIMESTAMP(3),
ADD COLUMN     "entUntil" TIMESTAMP(3),
ADD COLUMN     "pendingOwnerEmail" TEXT;

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "currentOrgId" TEXT,
ADD COLUMN     "digiadsSid" TEXT,
ADD COLUMN     "idToken" TEXT;

-- AlterTable
ALTER TABLE "User" DROP COLUMN "passwordHash",
DROP COLUMN "tiktokOpenId",
ADD COLUMN     "digiadsSub" TEXT;

-- DropTable
DROP TABLE "Invitation";

-- CreateIndex
CREATE UNIQUE INDEX "Organization_digiadsOrgId_key" ON "Organization"("digiadsOrgId");

-- CreateIndex
CREATE INDEX "Session_digiadsSid_idx" ON "Session"("digiadsSid");

-- CreateIndex
CREATE UNIQUE INDEX "User_digiadsSub_key" ON "User"("digiadsSub");

