CREATE TYPE "CampaignChannel" AS ENUM ('EMAIL', 'CALL', 'REPLY_IO');
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'READY', 'RUNNING', 'COMPLETED', 'FAILED');
CREATE TYPE "ContactCampaignStatus" AS ENUM ('SELECTED', 'QUEUED', 'SENT', 'FAILED', 'ADDED_TO_DIALER', 'RESPONDED', 'SKIPPED');
CREATE TYPE "ActivityChannel" AS ENUM ('EMAIL', 'CALL', 'TASK');

CREATE TABLE "User" (
  "id" TEXT NOT NULL,
  "salesforceUserId" TEXT NOT NULL,
  "salesforceOrgId" TEXT,
  "salesforceUsername" TEXT,
  "salesforceInstanceUrl" TEXT NOT NULL,
  "salesforceAccessToken" TEXT NOT NULL,
  "salesforceRefreshToken" TEXT,
  "salesforceTokenExpiry" TIMESTAMP(3),
  "salesforceScopes" TEXT[] NOT NULL,
  "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Campaign" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "ownerSalesforceUserId" TEXT NOT NULL,
  "salesforceCampaignId" TEXT,
  "name" TEXT NOT NULL,
  "team" TEXT,
  "campaignType" TEXT,
  "regions" TEXT[] NOT NULL,
  "industries" TEXT[] NOT NULL,
  "lookbackDays" INTEGER NOT NULL DEFAULT 90,
  "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
  "startDate" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "CampaignContact" (
  "id" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "salesforceContactId" TEXT NOT NULL,
  "salesforceAccountId" TEXT,
  "email" TEXT,
  "phone" TEXT,
  "firstName" TEXT,
  "lastName" TEXT,
  "status" "ContactCampaignStatus" NOT NULL DEFAULT 'SELECTED',
  "channel" "CampaignChannel" NOT NULL,
  "emailEngaged" BOOLEAN NOT NULL DEFAULT false,
  "lastEmailActivityAt" TIMESTAMP(3),
  "callEngaged" BOOLEAN NOT NULL DEFAULT false,
  "lastCallActivityAt" TIMESTAMP(3),
  "taskEngaged" BOOLEAN NOT NULL DEFAULT false,
  "lastTaskActivityAt" TIMESTAMP(3),
  "sentAt" TIMESTAMP(3),
  "failureReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CampaignContact_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "EmailSendLog" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "localDate" TEXT NOT NULL,
  "timezone" TEXT NOT NULL,
  "contactSalesforceId" TEXT NOT NULL,
  "messageId" TEXT,
  "subject" TEXT,
  "status" TEXT NOT NULL,
  "failureReason" TEXT,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmailSendLog_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "AuditLog" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "campaignId" TEXT,
  "action" TEXT NOT NULL,
  "entityType" TEXT NOT NULL,
  "entityId" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "User_salesforceUserId_key" ON "User"("salesforceUserId");
CREATE UNIQUE INDEX "Campaign_userId_salesforceCampaignId_key" ON "Campaign"("userId", "salesforceCampaignId");
CREATE INDEX "Campaign_userId_createdAt_idx" ON "Campaign"("userId", "createdAt");
CREATE UNIQUE INDEX "CampaignContact_campaignId_salesforceContactId_key" ON "CampaignContact"("campaignId", "salesforceContactId");
CREATE INDEX "CampaignContact_campaignId_status_idx" ON "CampaignContact"("campaignId", "status");
CREATE INDEX "CampaignContact_salesforceContactId_idx" ON "CampaignContact"("salesforceContactId");
CREATE INDEX "EmailSendLog_userId_localDate_status_idx" ON "EmailSendLog"("userId", "localDate", "status");
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt");
CREATE INDEX "AuditLog_campaignId_createdAt_idx" ON "AuditLog"("campaignId", "createdAt");

ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampaignContact" ADD CONSTRAINT "CampaignContact_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EmailSendLog" ADD CONSTRAINT "EmailSendLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;
