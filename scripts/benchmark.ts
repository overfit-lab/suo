import { Suo } from "../packages/core/index.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uid } from "../packages/storage/index.ts";
const home = mkdtempSync(join(tmpdir(), "suo-bench-"));
const core = new Suo(home);
const { s } = core;
try {
  const topics = Array.from({ length: 1000 }, (_, index) =>
    core.chats.topic("main", "项目 P" + index),
  );
  const insert = s.db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)");
  s.tx(() => {
    for (let seq = 1; seq <= 100000; seq++) {
      const topic = topics[seq % topics.length];
      insert.run(
        uid("m"),
        "main",
        seq,
        "user",
        topic.title +
          " 的计划，保留所有决定与断点，跟进第 " +
          seq +
          " 次讨论。",
        "web",
        Date.now(),
        "done",
        JSON.stringify({ topic: topic.id }),
      );
    }
    s.patch("main", { lastSeq: 100000 });
  });
  const times: number[][] = [[], [], []];
  for (let index = 0; index < 110; index++) {
    const start = performance.now();
    const row = core.chats.send("main", {
      text: `回到项目 P${100 + index}，下一步呢？`,
      clientMessageId: uid(),
    });
    const ack = performance.now();
    const message = s.msg(row.messageId);
    core.chats.context(message);
    s.search(`P${100 + index}`, "main", 10);
    const recall = performance.now();
    s.updateMessage(message.id, "done");
    if (index >= 10) {
      times[0].push(ack - start);
      times[1].push(recall - ack);
    }
  }
  for (let index = 0; index < 100; index++) {
    const at = Date.now();
    core.schedule("main", "提醒 " + index, at);
    await core.poll(at);
    times[2].push(Date.now() - at);
  }
  for (const [index, row] of times.entries()) {
    row.sort((left, right) => left - right);
    console.log(
      ["ack", "recall", "due poll"][index],
      `n=${row.length} P95=${row[94].toFixed(2)}ms max=${row.at(-1)!.toFixed(2)}ms`,
    );
  }
} finally {
  await core.close();
  rmSync(home, { recursive: true, force: true });
}
