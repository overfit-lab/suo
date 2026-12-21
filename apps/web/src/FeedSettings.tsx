import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil, Plus, RefreshCw, Rss, Trash2 } from "lucide-react";
import type { FeedSubscription } from "../../../packages/contracts/feed.ts";
import { api, flash, query, refresh, timestamp, type Snapshot } from "./api";
import { SettingsGroup, SettingRow } from "./SettingsParts";
import { IconButton } from "./components/Actions";
import { confirmChoice } from "./components/Decision";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Label } from "./components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";

const queryKey = ["feeds"];

const sourceLabels: Record<string, string> = {
  rss: "RSS",
  atom: "Atom",
  json: "JSON Feed",
  html: "网页监控",
};

export function FeedSettings({
  data,
  title,
}: {
  data: Snapshot;
  title: string;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<FeedSubscription | null>(null);
  const [url, setUrl] = useState("");
  const [customTitle, setCustomTitle] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState("15");

  const { data: feeds = [] } = useQuery({
    queryKey,
    queryFn: () => api<FeedSubscription[]>("feeds"),
    initialData: data.feeds ?? [],
    staleTime: 0,
  });

  function openAdd() {
    setEditing(null);
    setUrl("");
    setCustomTitle("");
    setIntervalMinutes("15");
    setDialogOpen(true);
  }

  function openEdit(feed: FeedSubscription) {
    setEditing(feed);
    setUrl(feed.url);
    setCustomTitle(feed.title);
    setIntervalMinutes(String(Math.max(1, Math.round(feed.intervalSeconds / 60))));
    setDialogOpen(true);
  }

  const save = useMutation({
    mutationFn: () => {
      const intervalSeconds = Math.max(
        5,
        Math.round((Number(intervalMinutes) || 15) * 60),
      );
      if (editing) {
        return api(
          "feeds/" + editing.id,
          {
            url: url.trim(),
            ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
            intervalSeconds,
          },
          "PATCH",
        );
      }
      return api("feeds", {
        url: url.trim(),
        ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
        intervalSeconds,
      });
    },
    onSuccess: async () => {
      const wasEditing = !!editing;
      setEditing(null);
      setUrl("");
      setCustomTitle("");
      setIntervalMinutes("15");
      setDialogOpen(false);
      await query.invalidateQueries({ queryKey });
      refresh();
      flash(wasEditing ? "已更新订阅" : "已添加订阅");
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api("feeds/" + id, undefined, "DELETE"),
    onSuccess: async () => {
      await query.invalidateQueries({ queryKey });
      refresh();
      flash("已取消订阅");
    },
  });

  const pollAll = useMutation({
    mutationFn: (id?: string) =>
      api<{ count: number }>("feeds/poll", id ? { id } : {}),
    onSuccess: async (res) => {
      await query.invalidateQueries({ queryKey });
      refresh();
      flash(res.count > 0 ? `发现 ${res.count} 条更新` : "当前已是最新");
    },
  });

  const busy = save.isPending || remove.isPending || pollAll.isPending;

  async function handleRemove(feed: FeedSubscription) {
    if (
      await confirmChoice("取消后将停止检查这个订阅源的更新。", {
        title: `取消订阅「${feed.title}」？`,
        detail: feed.url,
        accept: "取消订阅",
        destructive: true,
      })
    ) {
      remove.mutate(feed.id);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!url.trim() || busy) return;
    save.mutate();
  }

  return (
    <>
      <div className="settings-heading">
        <h2>{title}</h2>
        <div className="flex items-center gap-2">
          {feeds.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => pollAll.mutate(undefined)}
            >
              <RefreshCw />
              立即检查
            </Button>
          )}
          <Button size="sm" disabled={busy} onClick={openAdd}>
            <Plus />
            添加订阅
          </Button>
        </div>
      </div>

      <SettingsGroup title="已订阅内容源">
        {!feeds.length ? (
          <SettingRow
            title="还没有订阅内容源"
            note="支持 RSS、Atom、JSON Feed 或任意公开网页，有更新时会推送到收件箱。"
          >
            <Button variant="outline" size="sm" onClick={openAdd}>
              <Plus />
              添加第一个订阅
            </Button>
          </SettingRow>
        ) : (
          feeds.map((feed) => {
            const typeText = feed.sourceType
              ? sourceLabels[feed.sourceType] ?? feed.sourceType
              : "待检查";
            const checkedText = feed.lastChecked
              ? `上次检查 ${timestamp(feed.lastChecked, data.preferences.timezone)}`
              : "尚未检查";
            const note = [
              typeText,
              `${feed.itemCount} 条`,
              `每 ${Math.max(1, Math.round(feed.intervalSeconds / 60))} 分钟`,
              checkedText,
              feed.lastError ? `错误：${feed.lastError}` : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <SettingRow
                key={feed.id}
                title={feed.title}
                note={
                  <span>
                    <bdi className="block truncate">{feed.url}</bdi>
                    <span>{note}</span>
                  </span>
                }
              >
                <div className="flex items-center gap-1">
                  <IconButton
                    label={`检查 ${feed.title}`}
                    disabled={busy}
                    onClick={() => pollAll.mutate(feed.id)}
                  >
                    <RefreshCw />
                  </IconButton>
                  <IconButton
                    label={`编辑 ${feed.title}`}
                    disabled={busy}
                    onClick={() => openEdit(feed)}
                  >
                    <Pencil />
                  </IconButton>
                  <IconButton
                    label={`取消订阅 ${feed.title}`}
                    disabled={busy}
                    onClick={() => void handleRemove(feed)}
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              </SettingRow>
            );
          })
        )}
      </SettingsGroup>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => !busy && setDialogOpen(open)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Rss className="size-4" />
              {editing ? "编辑订阅源" : "添加订阅源"}
            </DialogTitle>
            <DialogDescription>
              {editing
                ? "修改订阅地址、显示名称或检查间隔；更改地址后将在下次检查时重新识别。"
                : "填写 RSS、Atom、JSON Feed 或公开网页地址，系统会自动发现网页中的订阅源。"}
            </DialogDescription>
          </DialogHeader>
          <form className="grid gap-4" onSubmit={handleSubmit}>
            <Label>
              订阅地址
              <Input
                type="url"
                required
                placeholder="https://example.com/feed.xml"
                value={url}
                onValueChange={setUrl}
                disabled={busy}
              />
            </Label>
            <Label>
              {editing ? "显示名称" : "显示名称（可选）"}
              <Input
                required={!!editing}
                placeholder={editing ? "输入显示名称" : "留空则自动识别"}
                value={customTitle}
                onValueChange={setCustomTitle}
                disabled={busy}
              />
            </Label>
            <Label>
              检查间隔（分钟）
              <Input
                type="number"
                min={1}
                max={1440}
                value={intervalMinutes}
                onValueChange={setIntervalMinutes}
                disabled={busy}
              />
            </Label>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setDialogOpen(false)}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={busy || !url.trim() || (!!editing && !customTitle.trim())}
              >
                {editing ? "保存修改" : "添加订阅"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
