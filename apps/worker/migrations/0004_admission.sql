CREATE TABLE IF NOT EXISTS admission_control (
 id INTEGER PRIMARY KEY CHECK(id=1),
 mode TEXT NOT NULL DEFAULT 'normal' CHECK(mode IN ('normal','lockdown')),
 generation INTEGER NOT NULL DEFAULT 0,
 changed_ms INTEGER NOT NULL DEFAULT 0,
 parent_done INTEGER NOT NULL DEFAULT 1 CHECK(parent_done IN (0,1)),
 general_done INTEGER NOT NULL DEFAULT 1 CHECK(general_done IN (0,1))
);
INSERT OR IGNORE INTO admission_control(id) VALUES(1);
CREATE TRIGGER IF NOT EXISTS admission_mode_transition AFTER UPDATE OF mode ON admission_control
WHEN NEW.mode<>OLD.mode BEGIN
 UPDATE admission_control SET generation=OLD.generation+1,
 changed_ms=MAX(OLD.changed_ms+1,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)),
 parent_done=0,general_done=0 WHERE id=1;
END;
CREATE VIEW IF NOT EXISTS admission_status AS
SELECT mode,generation,CASE WHEN parent_done=1 AND general_done=1 THEN 'ready' ELSE 'pending resets' END AS status,
 CASE parent_done WHEN 1 THEN 'ready' ELSE 'pending' END AS community,
 CASE general_done WHEN 1 THEN 'ready' ELSE 'pending' END AS general FROM admission_control;
