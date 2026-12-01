-- The invitation that was made for a staff account when it was set up.
ALTER TABLE users ADD COLUMN invite_link_id INTEGER REFERENCES invite_links(id) ON DELETE SET NULL;
