CREATE TABLE current_invite (
 id INTEGER PRIMARY KEY CHECK(id=1), status TEXT NOT NULL, code TEXT,
 changed INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0,
 heartbeat INTEGER NOT NULL DEFAULT 0, alert TEXT NOT NULL DEFAULT ''
);
INSERT INTO current_invite(id,status) VALUES(1,'offline');
CREATE TABLE receipts(nonce TEXT PRIMARY KEY, stamp INTEGER NOT NULL);
CREATE INDEX receipt_age ON receipts(stamp);
CREATE TABLE metrics(day TEXT, event TEXT, count INTEGER NOT NULL, PRIMARY KEY(day,event));
CREATE TABLE rotations(version INTEGER PRIMARY KEY, status TEXT NOT NULL);
CREATE TRIGGER log_rotation AFTER UPDATE OF version ON current_invite
WHEN new.status!=old.status OR new.changed!=old.changed
BEGIN INSERT INTO rotations VALUES(new.version,new.status); END;
