import { ArrowUpRight } from "lucide-react";
import type { Workspace } from "../main";
import { assistantSetup } from "../api/api";
import { Button } from "../components/ui/button";

export function Welcome({
  chat,
  name,
  data,
  show,
}: Pick<Workspace, "chat" | "data" | "show"> & { name: string }) {
  const setup = assistantSetup(data);
  return (
    <div className="greeting">
      <Button
        className="world-tree"
        variant="plain"
        size="plain"
        aria-label="探索行为树"
        onClick={() => show("tree")}
      >
        <img
          src="/world-tree.webp"
          width="640"
          height="320"
          alt="世界树"
          fetchPriority="high"
        />
        <span aria-hidden="true">
          探索行为树 <ArrowUpRight />
        </span>
      </Button>
      <h1>你好，我是{name}</h1>
      <p>今天有什么需要我帮忙的？</p>
      {!(chat.backend || data.preferences["agent.default"]) && (
        <Button
          className="setup-link"
          variant="outline"
          size="sm"
          onClick={() => show("settings", setup.section)}
        >
          {setup.title}
          <ArrowUpRight />
        </Button>
      )}
    </div>
  );
}
