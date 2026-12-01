-- When the couple marked the invitation message as sent.
ALTER TABLE invite_links ADD COLUMN sent_at TIMESTAMP;
