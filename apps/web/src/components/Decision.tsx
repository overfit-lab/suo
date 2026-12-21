import { useSyncExternalStore, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

type Decision = {
  title: string;
  message?: string;
  detail?: string;
  initial?: string;
  json?: boolean;
  accept?: string;
  dismiss?: string;
  destructive?: boolean;
};
type Pending = Decision & {
  id: number;
  finish: (value: string | null) => void;
};
const requests: Pending[] = [];
let sequence = 0;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function notify() {
  for (const listener of listeners) listener();
}
function request(options: Decision) {
  return new Promise<string | null>((resolve) => {
    const id = ++sequence;
    requests.push({
      ...options,
      id,
      finish(value) {
        if (requests[0]?.id !== id) return;
        requests.shift();
        resolve(value);
        notify();
      },
    });
    notify();
  });
}
export async function confirmChoice(
  message: string,
  options: Omit<Decision, "initial" | "message" | "title"> & {
    title?: string;
  } = {},
) {
  return (await request({ title: "确认操作", message, ...options })) !== null;
}
export function askValue(
  title: string,
  initial: string,
  options: Pick<Decision, "json" | "accept" | "message"> = {},
) {
  return request({ title, initial, ...options });
}
export async function confirmAction(text: string, fn: () => unknown) {
  if (await confirmChoice(text)) return fn();
}
export function DecisionHost() {
  const active = useSyncExternalStore(subscribe, () => requests[0]);
  return active ? <DecisionForm key={active.id} active={active} /> : null;
}
function DecisionForm({ active }: { active: Pending }) {
  const [value, setValue] = useState(active.initial ?? "");
  const [invalid, setInvalid] = useState(false);
  const cancel = () => active.finish(null);
  const field = {
    value,
    "aria-label": active.title,
    "aria-invalid": invalid,
    onValueChange: (next: string) => {
      setValue(next);
      setInvalid(false);
    },
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={"modal decision" + (active.detail ? " wide" : "")}
        {...(!active.message && { "aria-describedby": undefined })}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const element = (
            event.target as HTMLElement
          ).querySelector<HTMLElement>("input,textarea,button");
          element?.focus();
          if (element instanceof HTMLInputElement) element.select();
        }}
      >
        <header>
          <DialogTitle>{active.title}</DialogTitle>
        </header>
        <form
          className="modal-body"
          onSubmit={(event) => {
            event.preventDefault();
            if (active.json) {
              try {
                JSON.parse(value);
              } catch {
                setInvalid(true);
                return;
              }
            }
            active.finish(value);
          }}
        >
          {active.message && (
            <DialogDescription>{active.message}</DialogDescription>
          )}
          {active.detail && <pre tabIndex={0}>{active.detail}</pre>}
          {active.initial !== undefined &&
            (active.json ? (
              <Textarea
                className="code"
                rows={7}
                spellCheck={false}
                {...field}
              />
            ) : (
              <Input {...field} />
            ))}
          {invalid && (
            <span role="alert" className="red">
              JSON 格式有误，请检查引号和括号。
            </span>
          )}
          <div className="flex items-center justify-end gap-2 mt-2">
            <Button variant="outline" onClick={cancel}>
              {active.dismiss || "取消"}
            </Button>
            <Button
              type="submit"
              data-agent-confirm={active.destructive ? active.title : undefined}
              variant={active.destructive ? "destructive" : "default"}
            >
              {active.accept || "确认"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
