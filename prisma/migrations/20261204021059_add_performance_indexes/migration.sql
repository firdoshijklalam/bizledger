-- CreateIndex
CREATE INDEX "Notification_businessId_createdAt_idx" ON "Notification"("businessId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_businessId_isRead_createdAt_idx" ON "Notification"("businessId", "isRead", "createdAt");

-- CreateIndex
CREATE INDEX "Party_businessId_type_updatedAt_idx" ON "Party"("businessId", "type", "updatedAt");

-- CreateIndex
CREATE INDEX "Party_businessId_updatedAt_idx" ON "Party"("businessId", "updatedAt");

-- CreateIndex
CREATE INDEX "Product_businessId_updatedAt_idx" ON "Product"("businessId", "updatedAt");
