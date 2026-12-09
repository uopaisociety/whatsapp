CREATE TABLE IF NOT EXISTS mail_links (
 digest TEXT PRIMARY KEY, recipient TEXT NOT NULL, gateway TEXT NOT NULL,
 issued INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS mail_age ON mail_links(issued);
CREATE INDEX IF NOT EXISTS mail_recipient ON mail_links(recipient,issued);
CREATE INDEX IF NOT EXISTS mail_gateway ON mail_links(gateway,issued);
