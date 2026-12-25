import { uid, type Store } from "../storage/index.ts";
import type { Node } from "./evaluator.ts";
import type { Status } from "./machine.ts";

export type LeafStats = {
  uses: number;
  done: number;
  failed: number;
  last: number;
};
export type Activity = Record<string, LeafStats>;

interface PendingLeaf {
  leaf: string;
  owner: string;
  uses: number;
  done: number;
  failed: number;
  last: number;
}

function leaves(node: Node, visit: (leaf: Node) => void) {
  if (node.children) node.children.forEach((child) => leaves(child, visit));
  else visit(node);
}

export function assignLeafIds(root: Node, previous?: Node) {
  const available = new Map<string, string>();
  if (previous)
    leaves(previous, (node) => {
      if (node.leafId) available.set(node.leafId, node.type);
    });
  leaves(root, (node) => {
    if (available.get(node.leafId) === node.type) available.delete(node.leafId);
    else node.leafId = uid("leaf");
  });
}

export class TreeActivity {
  private store: Store;
  private record;
  private remove;
  private rows;
  private pending = new Map<string, PendingLeaf>();
  constructor(store: Store) {
    this.store = store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS tree_activity(
      leaf TEXT PRIMARY KEY, owner TEXT NOT NULL, uses INTEGER NOT NULL,
      done INTEGER NOT NULL, failed INTEGER NOT NULL, last INTEGER NOT NULL
    ) WITHOUT ROWID`);
    this.record = store.db
      .prepare(`INSERT INTO tree_activity VALUES(?,?,?,?,?,?)
      ON CONFLICT(leaf) DO UPDATE SET uses=uses+excluded.uses, done=done+excluded.done,
      failed=failed+excluded.failed, last=max(last,excluded.last)`);
    this.remove = store.db.prepare("DELETE FROM tree_activity WHERE owner=?");
    this.rows = store.db.prepare(
      "SELECT leaf,uses,done,failed,last FROM tree_activity",
    );
  }
  observe(
    path: string,
    node: Node,
    status: Status,
    started: boolean,
    buffered = false,
  ) {
    const owner = path.split(".")[0];
    const leaf = node.leafId ?? owner;
    const uses = Number(started);
    const done = Number(status === "success");
    const failed = Number(status === "failure");
    const last = started ? Date.now() : 0;
    if (!buffered) {
      this.record.run(leaf, owner, uses, done, failed, last);
      return;
    }
    const existing = this.pending.get(leaf);
    if (existing) {
      existing.uses += uses;
      existing.done += done;
      existing.failed += failed;
      existing.last = Math.max(existing.last, last);
    } else {
      this.pending.set(leaf, { leaf, owner, uses, done, failed, last });
    }
  }
  flush() {
    if (!this.pending.size) return;
    const batch = [...this.pending.values()];
    this.pending.clear();
    this.store.tx(() => {
      for (const row of batch) {
        this.record.run(
          row.leaf,
          row.owner,
          row.uses,
          row.done,
          row.failed,
          row.last,
        );
      }
    });
  }
  clear(owner: string) {
    for (const [leaf, row] of this.pending) {
      if (row.owner === owner) this.pending.delete(leaf);
    }
    this.remove.run(owner);
  }
  snapshot(): Activity {
    this.flush();
    return Object.fromEntries(
      this.rows.all().map(({ leaf, ...stats }) => [leaf, stats as LeafStats]),
    );
  }
}
