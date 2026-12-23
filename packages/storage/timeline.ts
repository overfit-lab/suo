import type { DatabaseSync } from "node:sqlite";

export function installTimeline(db: DatabaseSync) {
  const installed = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='timeline'",
    )
    .get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS timeline(
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation TEXT NOT NULL,
      message TEXT UNIQUE NOT NULL,
      boundary TEXT
    );
    CREATE INDEX IF NOT EXISTS timeline_chat ON timeline(conversation,position);
    CREATE INDEX IF NOT EXISTS message_reference ON messages(json_extract(meta,'$.reference')) WHERE json_extract(meta,'$.reference') IS NOT NULL;
    CREATE INDEX IF NOT EXISTS message_role ON messages(conversation,role,status,seq);
    CREATE TABLE IF NOT EXISTS timeline_versions(conversation TEXT PRIMARY KEY, revision INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS timeline_insert AFTER INSERT ON messages
      WHEN new.status='done' AND coalesce(json_extract(new.meta,'$.suppressed'),0)=0 BEGIN
      INSERT INTO timeline(conversation,message) VALUES(new.conversation,new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS timeline_delivery AFTER UPDATE ON messages
      WHEN new.status='done' AND coalesce(json_extract(new.meta,'$.suppressed'),0)=0
      AND (old.status!='done' OR json_extract(old.meta,'$.suppressed')=1) BEGIN
      INSERT INTO timeline(conversation,message) VALUES(new.conversation,new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS timeline_withdraw AFTER UPDATE ON messages
      WHEN new.status!='done' OR json_extract(new.meta,'$.suppressed')=1 BEGIN
      DELETE FROM timeline WHERE message=new.id;
    END;
    CREATE TRIGGER IF NOT EXISTS timeline_delete AFTER DELETE ON messages BEGIN
      DELETE FROM timeline WHERE message=old.id;
    END;
    ${["DELETE", "UPDATE"]
      .map(
        (event) => `
      CREATE TRIGGER IF NOT EXISTS timeline_revision_${event} AFTER ${event} ON messages
        WHEN old.status='done' AND ${event === "UPDATE" ? "(new.text!=old.text OR new.meta!=old.meta OR new.status!=old.status)" : "1"} BEGIN
        INSERT INTO timeline_versions(conversation,revision)
          SELECT old.conversation,1 UNION SELECT conversation,1 FROM messages
            WHERE json_extract(meta,'$.reference') IS NOT NULL AND json_extract(meta,'$.reference')=old.id
          ON CONFLICT(conversation) DO UPDATE SET revision=revision+1;
      END;`,
      )
      .join("\n")}
  `);
  if (!installed)
    db.exec(`
    INSERT INTO timeline(conversation,message)
      SELECT conversation,id FROM messages WHERE status='done'
        AND coalesce(json_extract(meta,'$.suppressed'),0)=0
      ORDER BY rowid;
  `);
}
