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
  private record;
  private remove;
  private rows;
  constructor(store: Store) {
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
  observe(path: string, node: Node, status: Status, started: boolean) {
    const owner = path.split(".")[0];
    this.record.run(
      node.leafId ?? owner,
      owner,
      Number(started),
      Number(status === "success"),
      Number(status === "failure"),
      started ? Date.now() : 0,
    );
  }
  clear(owner: string) {
    this.remove.run(owner);
  }
  snapshot(): Activity {
    return Object.fromEntries(
      this.rows.all().map(({ leaf, ...stats }) => [leaf, stats as LeafStats]),
    );
  }
}
