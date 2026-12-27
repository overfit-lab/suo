import { useEffect, useState, type RefObject } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import {
  profileFiles,
  profileLimit,
  assistantName,
  type ProfileKey,
  type ProfileDocument,
} from "../../../../packages/contracts/profile.ts";
import {
  toneIds,
  toneLabels,
} from "../../../../packages/contracts/settings.ts";
import { api, flash } from "../api/api";
import { Button } from "../components/ui/button";

import { Textarea } from "../components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "../components/ui/dialog";
import {
  Choice,
  SettingRow,
  SettingsGroup,
  PreferenceInput,
} from "./SettingsParts";
import { confirmChoice } from "../components/Decision";

const documents = {
  soul: {
    title: "性格与协作方式",
    description: "描述助手的性格、工作习惯，以及你希望它怎样与你配合。",
    hint: "例如，讨论想法时，先指出关键假设，再给出行动建议。",
  },
  user: {
    title: "关于我",
    description: "写下希望助手在日常聊天中了解的背景、目标和偏好。",
    hint: "例如，我在学习日语，解释生词时请标注读音。",
  },
};
function ProfileEditor({
  kind,
  unsaved,
}: {
  kind: ProfileKey;
  unsaved: RefObject<boolean>;
}) {
  const { title, description, hint } = documents[kind];
  const cache = useQueryClient();
  const queryKey = ["profile", kind];
  const { data, error, refetch } = useQuery({
    queryKey,
    queryFn: () => api<ProfileDocument>("profile/" + kind),
    staleTime: 0,
  });
  const [draft, setDraft] = useState<ProfileDocument>();
  useEffect(() => {
    if (!draft || draft.text === data?.text) return;
    unsaved.current = true;
    return () => {
      unsaved.current = false;
    };
  }, [draft, data, unsaved]);
  const save = useMutation({
    mutationFn: (value: ProfileDocument) =>
      api<ProfileDocument>("profile/" + kind, value, "PATCH"),
    onSuccess: (doc) => {
      cache.setQueryData(queryKey, doc);
      setDraft(undefined);
      flash("已保存，下次回复时生效");
    },
  });
  async function close() {
    if (save.isPending) return;
    if (
      draft?.text === data?.text ||
      (await confirmChoice("你修改的内容还没有保存。", {
        title: "放弃本次修改？",
        accept: "放弃修改",
      }))
    )
      setDraft(undefined);
  }
  return (
    <SettingRow title={title} stack note={description}>
      <div className="profile-preview">
        {error ? (
          <>
            <span role="alert">{error.message}</span>
            <Button variant="outline" onClick={() => refetch()}>
              重新加载
            </Button>
          </>
        ) : (
          <>
            <p>{data ? data.text.trim() || "尚未填写" : "正在读取…"}</p>
            <Button
              variant="outline"
              size="sm"
              disabled={!data}
              aria-label={"编辑" + title}
              onClick={() => {
                save.reset();
                setDraft(data);
              }}
            >
              <Pencil />
              编辑
            </Button>
          </>
        )}
      </div>
      <Dialog
        open={!!draft}
        onOpenChange={(open) => {
          if (!open) void close();
        }}
      >
        <DialogContent className="profile-dialog">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {description}
              保存后会随聊天发送给所选助手，请妥善保管密码等敏感信息。
            </DialogDescription>
          </DialogHeader>
          {draft && (
            <Textarea
              autoFocus
              aria-label={title}
              value={draft.text}
              onValueChange={(nextValue) =>
                setDraft({ ...draft, text: nextValue })
              }
              placeholder={hint}
              maxLength={profileLimit}
              disabled={save.isPending}
            />
          )}
          <small className="flex justify-between">
            <span>{profileFiles[kind]}</span>
            {draft?.text.length} / {profileLimit}
          </small>
          {save.error && <p role="alert">{save.error.message}</p>}
          <DialogFooter>
            <Button variant="ghost" onClick={close}>
              取消
            </Button>
            <Button
              disabled={!draft || draft.text === data?.text || save.isPending}
              onClick={() => draft && save.mutate(draft)}
            >
              保存设定
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingRow>
  );
}
export function ProfileSettings({
  prefs,
  save,
  unsaved,
}: {
  prefs: Record<string, string>;
  unsaved: RefObject<boolean>;
  save: (key: string, value: string) => Promise<void>;
}) {
  return (
    <>
      <SettingsGroup title="交流偏好">
        <SettingRow
          title="对话气质"
          note="自然陪伴像熟人一样交流；极简专业直接干练、只讲重点。"
        >
          <Choice
            label="对话气质"
            value={prefs.tone || "natural"}
            options={toneIds.map((value) => ({
              value,
              label: toneLabels[value],
            }))}
            change={(value) => void save("tone", value)}
          />
        </SettingRow>
        {(
          [
            ["persona", "助手名称", assistantName],
            ["language", "回复语言", "跟随你的语言"],
            ["style", "表达风格", "例如，简洁、直率"],
          ] as const
        ).map(([key, label, hint]) => (
          <SettingRow key={key} title={label}>
            <PreferenceInput
              label={label}
              hint={hint}
              value={prefs[key]}
              save={(value) => save(key, value)}
            />
          </SettingRow>
        ))}
      </SettingsGroup>
      <SettingsGroup title="长期设定">
        <ProfileEditor unsaved={unsaved} kind="soul" />
        <ProfileEditor unsaved={unsaved} kind="user" />
      </SettingsGroup>
    </>
  );
}
