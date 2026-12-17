-- The language a bot user picked on their first /start: 'id' or 'en'. NULL until they choose.
ALTER TABLE telegram_users ADD COLUMN IF NOT EXISTS language text;
