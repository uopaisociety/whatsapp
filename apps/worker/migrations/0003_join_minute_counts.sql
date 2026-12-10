-- Forward-only aggregate capture. Never infer minutes from historical daily totals.
CREATE TABLE IF NOT EXISTS join_minute_counts (
 minute INTEGER NOT NULL, event TEXT NOT NULL, source TEXT NOT NULL, n INTEGER NOT NULL,
 PRIMARY KEY(minute,event,source)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS join_minute_insert AFTER INSERT ON metrics
WHEN instr(NEW.event, ':')>0 AND substr(NEW.event,1,instr(NEW.event,':')-1) IN ('redirect','rejected','limited','unavailable')
 AND substr(NEW.event,instr(NEW.event,':')+1) IN ('instagram','linktree','inbox','welcome_email','upsu','luma','qr','website','direct')
 AND NEW.day=date('now') AND NEW.count=1
BEGIN
 INSERT INTO join_minute_counts VALUES (
  unixepoch()/60*60, substr(NEW.event,1,instr(NEW.event,':')-1),
  CASE substr(NEW.event,instr(NEW.event,':')+1) WHEN 'direct' THEN 'unattributed' ELSE substr(NEW.event,instr(NEW.event,':')+1) END,1
 ) ON CONFLICT(minute,event,source) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER IF NOT EXISTS join_minute_update AFTER UPDATE OF count ON metrics
WHEN instr(NEW.event, ':')>0 AND substr(NEW.event,1,instr(NEW.event,':')-1) IN ('redirect','rejected','limited','unavailable')
 AND substr(NEW.event,instr(NEW.event,':')+1) IN ('instagram','linktree','inbox','welcome_email','upsu','luma','qr','website','direct')
 AND NEW.day=date('now') AND NEW.count=OLD.count+1
BEGIN
 INSERT INTO join_minute_counts VALUES (
  unixepoch()/60*60, substr(NEW.event,1,instr(NEW.event,':')-1),
  CASE substr(NEW.event,instr(NEW.event,':')+1) WHEN 'direct' THEN 'unattributed' ELSE substr(NEW.event,instr(NEW.event,':')+1) END,1
 ) ON CONFLICT(minute,event,source) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER IF NOT EXISTS join_minute_email AFTER UPDATE OF used ON mail_links
WHEN OLD.used=0 AND NEW.used=1
BEGIN
 INSERT INTO join_minute_counts VALUES(unixepoch()/60*60,'email_redeemed','unattributed',1)
 ON CONFLICT(minute,event,source) DO UPDATE SET n=n+1;
END;
CREATE TRIGGER IF NOT EXISTS join_minute_expiry AFTER UPDATE OF heartbeat ON current_invite
BEGIN
 DELETE FROM join_minute_counts WHERE minute<(unixepoch()/60*60)-1209600;
END;
CREATE VIEW IF NOT EXISTS join_activity_utc AS
 SELECT datetime(minute,'unixepoch') AS minute_utc,event,source,n AS count
 FROM join_minute_counts WHERE minute>=(unixepoch()/60*60)-1209600;
