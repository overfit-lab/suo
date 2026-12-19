import { useState, useDeferredValue } from "react";
import { Plus, Search, X } from "lucide-react";
import { stateLabels } from "../../../packages/contracts/labels";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { PanelForm } from "./PanelForm";
import { PanelRows } from "./PanelRows";
import { MemoryList } from "./MemoryList";
import type { PanelState } from "./usePanel";
import "./library.css";

export function Library(state: PanelState) {
  const { panel, chat, work, rows } = state;
  const memory = panel === "记忆";
  const [adding, toggle] = useState<boolean | null>(null);
  const [term, setTerm] = useState("");
  const search = useDeferredValue(term.trim());
  const [status, filter] = useState("");
  const options = memory
    ? ["proposed", "confirmed", "archived"].map((key) => [
        key,
        stateLabels[key],
      ])
    : [
        ["bound", "已绑定"],
        ["pending", "待绑定"],
      ];
  const projects = rows
    .filter(
      (row) =>
        (!status || !!row.directory === (status === "bound")) &&
        [row.title, row.target, row.directory, row.folder, row.user].some((x) =>
          x?.toLowerCase().includes(search.toLowerCase()),
        ),
    )
    .sort(
      (a, b) =>
        Number(b.id === chat.projectId) - Number(a.id === chat.projectId),
    );
  return (
    <div className="library">
      <header>
        <div>
          <h1>{panel}</h1>
          <small>当前聊天 · {chat.title}</small>
        </div>
        <Button
          aria-expanded={!!adding}
          variant={adding ? "outline" : "default"}
          onClick={() => toggle(!adding)}
        >
          {adding ? (
            <>
              <X />
              收起
            </>
          ) : (
            <>
              <Plus />
              添加{panel}
            </>
          )}
        </Button>
      </header>
      <div hidden={!adding}>
        {adding !== null ? (
          <PanelForm
            {...state}
            onSaved={() => {
              toggle(null);
              setTerm("");
              filter("");
            }}
          />
        ) : null}
      </div>
      <div className="library-tools">
        <div className="library-search">
          <Search />
          <Input
            type="search"
            maxLength={500}
            aria-label={"查找" + panel}
            placeholder={memory ? "查找名称或内容" : "查找项目、主机或目录"}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </div>
        <div role="group" aria-label={panel + "状态"}>
          {[["", "全部"], ...options].map(([key, label]) => (
            <Button
              key={key}
              size="sm"
              variant="ghost"
              aria-pressed={status === key}
              onClick={() => filter(key)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
      {memory ? (
        <MemoryList
          key={JSON.stringify([search, status])}
          {...work}
          search={search}
          status={status}
        />
      ) : projects.length ? (
        <div className="project-grid">
          <PanelRows {...state} rows={projects} />
        </div>
      ) : (
        <p className="library-empty">
          {rows.length
            ? "没有匹配的项目，试试其他名称或目录。"
            : "添加项目后，可以关联当前聊天或绑定项目目录。"}
        </p>
      )}
    </div>
  );
}
