-- Promo codes can be limited to some plans. NULL means every plan.
ALTER TABLE store_promos ADD COLUMN IF NOT EXISTS package_ids text[];

-- One Telegram ID may use a code once. Enforced here too, so two orders sent at the same
-- moment cannot both pass the check in the app. Rejected, cancelled and expired orders free it.
CREATE UNIQUE INDEX IF NOT EXISTS uq_store_orders_promo_once ON store_orders (telegram_id, promo_code)
  WHERE promo_code IS NOT NULL AND status NOT IN ('rejected', 'cancelled', 'expired');
