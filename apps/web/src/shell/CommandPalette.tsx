import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { MessageCircle, Moon, Search, SquarePen, Sun } from "lucide-react";
import { action, botDisplayName } from "../api/api";
import { destinations } from "../api/destinations";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "../components/ui/command";
import type { Workspace } from "../main";
import "./commandPalette.css";

export function CommandPalette({
  work,
  open,
  onOpenChange,
}: {
  work: Workspace;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data, chat, go, show, create, theme } = work;
  const isDark = theme === "dark";
  const mainChat = data.conversations.find((row) => row.id === "main");
  const activeChats = data.conversations.filter(
    (row) => !row.archived && row.id !== "main",
  );
  const pages = destinations.filter((page) => page.group !== "internal");

  function run(fn: () => void) {
    onOpenChange(false);
    fn();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop className="command-palette-backdrop" />
      <DialogContent
        className="command-palette-dialog"
        data-suo-slot="command-palette"
      >
        <DialogTitle className="sr-only">快速跳转与操作</DialogTitle>
        <Command label="快速跳转与操作">
          <CommandInput placeholder="搜索页面、聊天或快捷操作…" />
          <CommandList className="command-palette-list">
            <CommandEmpty>没有匹配的项目</CommandEmpty>
            {mainChat && (
              <>
                <CommandGroup>
                  <CommandItem
                    value={`${botDisplayName(data.preferences)} 主对话 main home`}
                    onSelect={() => run(() => go("main"))}
                  >
                    <img src="/mark.svg" alt="" width={16} height={16} />
                    <span>{botDisplayName(data.preferences)}</span>
                    {mainChat.lastSeq > (mainChat.read || 0) && (
                      <i className="command-palette-unread" aria-label="未读" />
                    )}
                  </CommandItem>
                </CommandGroup>
                <CommandSeparator />
              </>
            )}
            <CommandGroup heading="快捷操作">
              <CommandItem
                value="新建聊天 new chat"
                onSelect={() => run(() => void create())}
              >
                <SquarePen />
                <span>新建聊天</span>
                <CommandShortcut>Ctrl N</CommandShortcut>
              </CommandItem>
              <CommandItem
                value="搜索历史消息 search history"
                onSelect={() => run(() => void show("search"))}
              >
                <Search />
                <span>搜索历史消息</span>
              </CommandItem>
              <CommandItem
                value={isDark ? "切换到浅色外观 light theme" : "切换到深色外观 dark theme"}
                onSelect={() =>
                  run(() => {
                    void action(chat.id, "config", {
                      values: { theme: isDark ? "light" : "dark" },
                    });
                  })
                }
              >
                {isDark ? <Sun /> : <Moon />}
                <span>{isDark ? "切换到浅色外观" : "切换到深色外观"}</span>
              </CommandItem>
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup heading="页面">
              {pages.map(({ id, title, icon: Icon }) => (
                <CommandItem
                  key={id}
                  value={`${title} ${id}`}
                  onSelect={() => run(() => void show(id))}
                >
                  <Icon />
                  <span>{title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
            {activeChats.length > 0 && (
              <>
                <CommandSeparator />
                <CommandGroup heading="聊天">
                  {activeChats.slice(0, 20).map((row) => (
                    <CommandItem
                      key={row.id}
                      value={`${row.title} ${row.id}`}
                      onSelect={() => run(() => go(row.id))}
                    >
                      <MessageCircle />
                      <span className="truncate">{row.title}</span>
                      {row.lastSeq > (row.read || 0) && (
                        <i className="command-palette-unread" aria-label="未读" />
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
