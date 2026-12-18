import { useState } from "react";
import { Check, GitFork, Workflow } from "lucide-react";
import type { Node } from "../../../packages/behavior/index.ts";
import {
  actionsFor,
  branchNames,
  defaultParent,
  type Phase,
  type Parent,
} from "../../../packages/contracts/behavior";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "./components/ui/dialog";
import { Button } from "./components/ui/button";
import { Label } from "./components/ui/label";
import { Input } from "./components/ui/input";
import { ScopeField, TriggerField } from "./BranchFields";
import { NodeFields, kinds, createNode } from "./TreeNodes";
import {
  availableSkills,
  saveBranch,
  triggerDefaults,
  type Draft,
} from "./treeDraft";
import { flash, type Snapshot } from "./api";

export function CreateBranch({
  parent,
  chat,
  data,
  close,
  edit,
}: {
  parent: Parent;
  chat: string;
  data: Snapshot;
  close: (saved?: string) => void;
  edit: (draft: Draft) => void;
}) {
  const direct = parent === "root";
  const [title, rename] = useState("");
  const [scope, choose] = useState<string | undefined>(chat);
  const [{ phase, on }, setTrigger] = useState(() =>
    triggerDefaults(
      parent,
      (Object.keys(defaultParent) as Phase[]).find(
        (key) => defaultParent[key] === parent,
      ) ?? "event",
    ),
  );
  const [keyword, setKeyword] = useState("");
  const [step, setStep] = useState<Node>();
  const [busy, lock] = useState(false);
  const actions = actionsFor[phase].filter(
    (type) => type !== "stop" || phase === "before_action",
  );
  const message = phase === "event" && on === "message.received";
  const ready =
    title.trim() &&
    on.trim() &&
    step &&
    (step.type !== "skill" || step.skillId) &&
    (step.template === undefined || step.template.trim()) &&
    (step.reason === undefined || step.reason.trim());
  async function finish(save: boolean) {
    if (!step || !ready || busy) return;
    const children: Node[] = [];
    if (message && keyword.trim())
      children.push({
        type: "condition",
        path: "event.text",
        op: "contains",
        value: keyword.trim(),
      });
    children.push(step);
    const draft: Draft = {
      title: title.trim(),
      spec: {
        parent,
        phase,
        on: on.trim(),
        scope: { conversationId: scope },
        order: 100,
        root: { type: "sequence", children },
      },
    };
    if (!save) return edit(draft);
    lock(true);
    try {
      const result = await saveBranch(chat, draft);
      close(result.id);
      flash(`已启用「${result.title}」`);
    } catch {
      lock(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="branch-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitFork size={20} />
            {direct ? "新建根分支" : `添加规则 · ${branchNames[parent]}`}
          </DialogTitle>
          <DialogDescription>
            {direct
              ? "选择什么时候触发，以及梭要做的事。可在画布中组合多个步骤。"
              : "保存后，规则会在这个分支里运行。"}
          </DialogDescription>
        </DialogHeader>
        <div className="branch-form">
          <div className="branch-pair">
            <Label>
              名称
              <Input
                value={title}
                maxLength={120}
                placeholder={direct ? "给分支起个名字" : "给规则起个名字"}
                onChange={(e) => rename(e.target.value)}
              />
            </Label>
            <ScopeField
              chats={data.chats}
              value={scope}
              change={(value) => {
                choose(value);
                if (step?.type === "skill") setStep(undefined);
              }}
            />
          </div>
          <div className="branch-pair">
            <TriggerField
              phase={phase}
              parent={parent}
              on={on}
              change={(on) => setTrigger((prev) => ({ ...prev, on }))}
              changePhase={(next, event) => {
                const config = triggerDefaults(parent, next);
                if (event !== undefined) config.on = event;
                setTrigger(config);
                setStep(undefined);
              }}
            />
            {message && (
              <Label>
                消息包含 <span className="text-muted-foreground">（选填）</span>
                <Input
                  value={keyword}
                  placeholder="留空时匹配每条消息"
                  onChange={(e) => setKeyword(e.target.value)}
                />
              </Label>
            )}
          </div>
          <fieldset>
            <legend>执行动作</legend>
            <div className="branch-options">
              {actions.map((type) => {
                const [label, Icon] = kinds[type];
                return (
                  <Button
                    key={type}
                    variant="outline"
                    aria-pressed={step?.type === type}
                    onClick={() => {
                      if (type !== step?.type) setStep(createNode(type, phase));
                    }}
                  >
                    <Icon />
                    {label}
                    {step?.type === type && <Check className="ml-auto" />}
                  </Button>
                );
              })}
            </div>
          </fieldset>
          {step && (
            <NodeFields
              node={step}
              skills={availableSkills(data.skills, scope || chat)}
              patch={(fields) => setStep({ ...step, ...fields })}
            />
          )}
          {phase === "event" && direct && (
            <p className="branch-hint">
              {message && !keyword.trim() ? "当前设置会匹配每条消息。" : ""}
              满足条件时，梭会执行这个分支。其他事件继续由「消息分发」处理。
            </p>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={!ready || busy}
            onClick={() => finish(false)}
          >
            <Workflow />
            在画布中编辑
          </Button>
          <Button disabled={!ready || busy} onClick={() => finish(true)}>
            保存并启用
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
