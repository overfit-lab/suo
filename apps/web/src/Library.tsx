import { useState, useDeferredValue } from "react";
import { Plus, Search, X } from "lucide-react";
import { stateLabels } from "../../../packages/contracts/labels";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { PanelForm } from "./PanelForm";
import { MemoryList } from "./MemoryList";
import type { PanelState } from "./usePanel";
import "./library.css";

export function Library(state: PanelState) {
  const { panel, chat, work } = state;
  const [adding, toggle] = useState<boolean | null>(null);
  const [term, setTerm] = useState("");
  const search = useDeferredValue(term.trim());
  const [status, filter] = useState("");
  const options = ["proposed", "confirmed", "archived"].map((key) => [
    key,
    stateLabels[key],
  ]);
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
            placeholder="查找名称或内容"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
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
      <MemoryList
        key={JSON.stringify([search, status])}
        {...work}
        search={search}
        status={status}
      />
    </div>
  );
}
