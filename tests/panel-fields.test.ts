import { test } from "node:test";
import assert from "node:assert/strict";
import { panelFields } from "../apps/web/src/panelFields.ts";

const row = {
  body: "正文",
  checkpoint: { next: "核对结果" },
  directory: "/tmp/work",
  progress: "- 第一步\n- 第二步",
  question: "**确认** 是否继续？",
  error: "```\n失败输出\n```",
  result: "## 完成\n\n已生成报告",
};

test("task panel renders execution fields as Markdown and keeps other fields plain", () => {
  const fields = panelFields("任务", row);
  assert.deepEqual(
    fields.map(({ key, markdown }) => [key, markdown]),
    [
      ["body", false],
      ["checkpoint", false],
      ["directory", false],
      ["progress", true],
      ["question", true],
      ["error", true],
      ["result", true],
    ],
  );
  assert.equal(fields[1].value, "下一步 · 核对结果");
});

test("other panels keep every field as plain text", () => {
  for (const panel of ["话题", "项目", "日程", "已归档", "文件"]) {
    const fields = panelFields(panel, row);
    assert.equal(
      fields.some(({ markdown }) => markdown),
      false,
      panel,
    );
    assert.deepEqual(
      fields.map(({ key }) => key),
      [
        "body",
        "checkpoint",
        "directory",
        "progress",
        "question",
        "error",
        "result",
      ],
    );
  }
  assert.deepEqual(
    panelFields("任务", { directory: "/tmp", progress: "", error: null }),
    [{ key: "directory", value: "/tmp", markdown: false }],
  );
});
