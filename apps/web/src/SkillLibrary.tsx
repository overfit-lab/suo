import { useState } from "react";
import { FileCode2, FileText, Search } from "lucide-react";
import { type ConfigurationState } from "./useConfiguration";
import { Input } from "./components/ui/input";
import { SkillDetail } from "./SkillDetail";
import "./skills.css";

type FilterMode = "all" | "enabled" | "inactive";

export function SkillLibrary(state: ConfigurationState) {
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [selection, select] = useState<string>();

  if (!state.rows.length) return null;

  const groups = Map.groupBy(state.rows, (row) => row.skillId);
  const query = search.trim().toLowerCase();
  const allGroups = [...groups.values()].map((group) =>
    group.sort((left, right) => right.version - left.version),
  );
  const enabledCount = allGroups.filter((group) =>
    group.some((skill) => skill.enabled),
  ).length;
  const matches = allGroups.filter((group) => {
    const hasEnabled = group.some((skill) => skill.enabled);
    if (filterMode === "enabled" && !hasEnabled) return false;
    if (filterMode === "inactive" && hasEnabled) return false;
    return group.some((skill) =>
      (skill.title + " " + skill.description).toLowerCase().includes(query),
    );
  });

  const versions =
    matches.find((group) => group.some((skill) => skill.id === selection)) ??
    matches[0];
  const selected =
    versions?.find((skill) => skill.id === selection) ?? versions?.[0];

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
              ["all", `全部 (${allGroups.length})`],
              ["enabled", `已启用 (${enabledCount})`],
              ["inactive", `未启用 (${allGroups.length - enabledCount})`],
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
            matches.map(([latest, ...older]) => {
              const Icon = latest.kindName === "program" ? FileCode2 : FileText;
              const active = [latest, ...older].filter(
                (skill) => skill.enabled,
              );
              const pendingGrant =
                !active.length &&
                latest.kindName === "program" &&
                !latest.executionGranted;
              return (
                <button
                  type="button"
                  key={latest.skillId}
                  className="skill-catalog-item"
                  disabled={state.busy}
                  aria-pressed={latest.skillId === selected?.skillId}
                  onClick={() => choose(latest.id)}
                >
                  <Icon aria-hidden="true" />
                  <span className="skill-catalog-copy">
                    <span className="truncate">{latest.title}</span>
                    <small>
                      <i
                        className="skill-dot"
                        data-state={
                          active.length
                            ? "active"
                            : pendingGrant
                              ? "pending"
                              : "idle"
                        }
                        aria-hidden="true"
                      />
                      {active.length
                        ? "已启用 · " +
                          active.map((skill) => "v" + skill.version).join("、")
                        : pendingGrant
                          ? "待授权"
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
        <SkillDetail
          state={state}
          versions={versions}
          skill={selected}
          choose={choose}
        />
      ) : (
        <div className="skill-detail skill-detail-empty">
          <p className="skill-muted">没有匹配的技能</p>
        </div>
      )}
    </div>
  );
}
