CREATE TYPE "CampaignSyncStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'PARTIAL', 'COMPLETED', 'FAILED');

ALTER TYPE "ContactCampaignStatus" ADD VALUE 'SYNCED_TO_SALESFORCE';

ALTER TABLE "Campaign"
  ADD COLUMN "countries" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "states" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "timeZones" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "hqRegions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "filters" JSONB,
  ADD COLUMN "salesforceSyncStatus" "CampaignSyncStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "salesforceSyncError" TEXT,
  ADD COLUMN "salesforceSyncedAt" TIMESTAMP(3),
  ADD COLUMN "syncStartedAt" TIMESTAMP(3);

ALTER TABLE "CampaignContact"
  ADD COLUMN "salesforceCampaignMemberId" TEXT;

CREATE INDEX "Campaign_userId_salesforceSyncStatus_idx"
  ON "Campaign"("userId", "salesforceSyncStatus");

CREATE INDEX "CampaignContact_campaignId_status_idx"
  ON "CampaignContact"("campaignId", "status");
