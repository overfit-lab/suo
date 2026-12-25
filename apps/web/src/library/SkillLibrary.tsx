import { useState } from "react";
import { FileCode2, FileText, Search } from "lucide-react";
import { type ConfigurationState } from "../settings/useConfiguration";
import type { Item } from "../api/api";
import { Input } from "../components/ui/input";
import { SkillDetail } from "./SkillDetail";
import { stateLabels } from "../../../../packages/contracts/labels";
import "./skills.css";

type FilterMode = "all" | "enabled" | "inactive";

function activeSkill(skill: Item) {
  return !!skill.enabled && skill.status !== "proposed";
}

export function SkillLibrary(state: ConfigurationState) {
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [selection, select] = useState<string>();

  if (!state.rows.length) return null;

  const query = search.trim().toLowerCase();
  const skills = [...state.rows].sort((left, right) =>
    String(left.title).localeCompare(String(right.title)),
  );
  const enabledCount = skills.filter(activeSkill).length;
  const matches = skills.filter((skill) => {
    const active = activeSkill(skill);
    if (filterMode === "enabled" && !active) return false;
    if (filterMode === "inactive" && active) return false;
    return (
      String(skill.title) + " " + String(skill.description ?? "")
    )
      .toLowerCase()
      .includes(query);
  });
  const selected =
    matches.find((skill) => skill.id === selection) ?? matches[0];

  function choose(id?: string) {
    select(id);
    state.set(null);
  }

  return (
    <div className="skill-library" data-suo-slot="skill-library">
      <aside className="skill-catalog" aria-label="技能目录">
        <div className="skill-search">
          <Search aria-hidden="true" />
          <Input
            type="search"
            aria-label="搜索技能"
            placeholder="搜索技能"
            value={search}
            disabled={state.busy}
            onValueChange={(nextValue) => {
              setSearch(nextValue);
              choose();
            }}
          />
        </div>
        <div className="skill-filters" role="group" aria-label="按状态筛选技能">
          {(
            [
              ["all", `全部 (${skills.length})`],
              ["enabled", `已启用 (${enabledCount})`],
              ["inactive", `未启用 (${skills.length - enabledCount})`],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={filterMode === mode}
              disabled={state.busy}
              onClick={() => {
                setFilterMode(mode);
                choose();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="skill-catalog-list">
          {!matches.length ? (
            <p className="skill-catalog-empty">没有匹配的技能</p>
          ) : (
            matches.map((skill) => {
              const Icon = skill.kindName === "program" ? FileCode2 : FileText;
              const active = activeSkill(skill);
              const pending = skill.status === "proposed" || skill.pendingVersion != null;
              return (
                <button
                  type="button"
                  key={skill.id}
                  className="skill-catalog-item"
                  disabled={state.busy}
                  aria-pressed={skill.id === selected?.id}
                  onClick={() => choose(skill.id)}
                >
                  <Icon aria-hidden="true" />
                  <span className="skill-catalog-copy">
                    <span className="truncate">{skill.title}</span>
                    <small>
                      <i
                        className="skill-dot"
                        data-state={active ? "active" : pending ? "pending" : "idle"}
                        aria-hidden="true"
                      />
                      {active
                        ? `已启用 · ${stateLabels[skill.status] || skill.status}`
                        : pending
                          ? "待审核"
                          : "未启用"}
                    </small>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </aside>
      {selected ? (
        <SkillDetail state={state} skill={selected} choose={choose} />
      ) : (
        <div className="skill-detail skill-detail-empty">
          <p className="skill-muted">没有匹配的技能</p>
        </div>
      )}
    </div>
  );
}
