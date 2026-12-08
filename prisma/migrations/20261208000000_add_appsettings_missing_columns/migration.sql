-- =============================================================================
-- ADD MISSING AppSettings COLUMNS (idempotent)
-- =============================================================================
-- The healing migration (20261126060000) uses CREATE TABLE IF NOT EXISTS which
-- does NOT add missing columns to an already-existing table. Production DB has
-- an AppSettings table from a prior partial migration but lacks newer columns.
-- This migration safely adds any missing columns using ALTER TABLE ... ADD COLUMN IF NOT EXISTS.
-- =============================================================================

-- Add missing columns to AppSettings table (idempotent - no-op if column exists)
DO $$
BEGIN
    -- Phase 3 additions (auth/gates)
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'userRole') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "userRole" TEXT NOT NULL DEFAULT 'owner';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'telegramEnabled') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "telegramEnabled" BOOLEAN NOT NULL DEFAULT false;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'driveEnabled') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "driveEnabled" BOOLEAN NOT NULL DEFAULT false;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'biometricEnabled') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "biometricEnabled" BOOLEAN NOT NULL DEFAULT false;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'gateOwnerSwitch') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "gateOwnerSwitch" BOOLEAN NOT NULL DEFAULT true;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'gateHighValueDiscount') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "gateHighValueDiscount" BOOLEAN NOT NULL DEFAULT true;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'gateDiscountLimit') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "gateDiscountLimit" DECIMAL(18,2) NOT NULL DEFAULT 5000;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'gateDataExport') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "gateDataExport" BOOLEAN NOT NULL DEFAULT true;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'gateInventoryPrice') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "gateInventoryPrice" BOOLEAN NOT NULL DEFAULT true;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'gateDangerZone') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "gateDangerZone" BOOLEAN NOT NULL DEFAULT true;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'externalScannerEnabled') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "externalScannerEnabled" BOOLEAN NOT NULL DEFAULT false;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'defaulterRegistryEnabled') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "defaulterRegistryEnabled" BOOLEAN NOT NULL DEFAULT true;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'gateLockdownUntil') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "gateLockdownUntil" TIMESTAMP(3);
    END IF;

    -- PRD Part 37 §1.1: Merchant control toggles
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'onlineSalesEnabled') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "onlineSalesEnabled" BOOLEAN NOT NULL DEFAULT true;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'offlineOnlyMode') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "offlineOnlyMode" BOOLEAN NOT NULL DEFAULT false;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'cloudSyncMode') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "cloudSyncMode" BOOLEAN NOT NULL DEFAULT false;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'telegramFileIdMode') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "telegramFileIdMode" BOOLEAN NOT NULL DEFAULT false;
    END IF;

    -- PRD Part 37 §3: Dual-profile switching
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'appMode') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "appMode" TEXT NOT NULL DEFAULT 'merchant';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'cardPreferences') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "cardPreferences" TEXT;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'dashboardCards') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "dashboardCards" TEXT;
    END IF;

    -- §DASHBOARD-CUSTOMIZATION
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'dashboardSections') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "dashboardSections" TEXT;
    END IF;

    -- §NOTIFICATION-CHANNELS
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'notificationChannels') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "notificationChannels" TEXT;
    END IF;

    -- §REWARDS
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'rewardThreshold') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "rewardThreshold" DECIMAL(18,2) NOT NULL DEFAULT 400;
    END IF;

    -- §PRODUCT-FEEDBACK
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'feedbackDelayHours') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "feedbackDelayHours" INTEGER NOT NULL DEFAULT 48;
    END IF;

    -- §MESSAGE-TEMPLATES (the column causing P2022)
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'messageTemplates') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "messageTemplates" TEXT;
    END IF;

    -- Ensure updatedAt has proper default (should already exist from base table)
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'AppSettings' AND column_name = 'updatedAt') THEN
        ALTER TABLE "AppSettings" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
    END IF;

    RAISE NOTICE 'AppSettings missing columns migration completed';
END $$;