-- §PHASE-B/HIGH-1.3: Invoice.paidAt — timestamp when the invoice was FIRST
-- fully paid (status → 'paid'). Authoritative source for the A–E quality
-- grade's avgPaymentDays (previously proxied by Date.now() at recalc time,
-- inflating payment speed on every recalculation and drifting worse daily).
--
-- Nullable: NULL for unpaid/partial invoices AND legacy paid rows (created
-- before this column — grade-calculator falls back to updatedAt for those).
-- No backfill: writing a guessed payment date into financial history would
-- be worse than the documented one-time approximation.
ALTER TABLE "Invoice" ADD COLUMN     "paidAt" TIMESTAMP(3);
