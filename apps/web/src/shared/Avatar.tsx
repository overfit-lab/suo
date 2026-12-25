import { MessageAvatar } from "../components/ui/message";
import { CircleAlert } from "lucide-react";
export function Avatar({ error = false }: { error?: boolean }) {
  return (
    <MessageAvatar className={"suo-avatar" + (error ? " warning" : "")}>
      {error ? (
        <CircleAlert aria-label="回复失败" />
      ) : (
        <img src="/mark.svg" alt="" width={20} />
      )}
    </MessageAvatar>
  );
}
