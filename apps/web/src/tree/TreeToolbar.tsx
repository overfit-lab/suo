import {
  Columns2,
  Download,
  Ellipsis,
  GitFork,
  History,
  Import,
  List,
  Play,
  Plus,
  Share2,
} from "lucide-react";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { Button } from "../components/ui/button";
import { TreeSearch } from "./TreeNavigation";
import type { Model, TreeItem } from "./treeModel";

export type ViewMode = "canvas" | "split" | "list";
export type ToolPanel = "分享" | "导入" | "仿真" | "历史";

export function TreeToolbar({
  mode,
  setMode,
  custom,
  model,
  changeFocus,
  search,
  onSearch,
  active,
  root,
  select,
  panel,
  openTool,
  editing,
  busy,
  onAdd,
  onExport,
  searchRef,
}: {
  mode: ViewMode;
  setMode: (next: ViewMode) => void;
  custom: boolean;
  model: Model;
  changeFocus: (next: string) => void;
  search: string;
  onSearch: (term: string) => void;
  active: string;
  root?: TreeItem;
  select: (item: TreeItem) => void;
  panel?: ToolPanel;
  openTool: (next: ToolPanel) => void;
  editing: boolean;
  busy: boolean;
  onAdd: () => void;
  onExport: (format: "svg" | "png") => void;
  searchRef?: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <header className="bt-toolbar" data-suo-slot="tree-toolbar">
      <div className="bt-toolbar-start">
        <SegmentedControl
          className="bt-segmented"
          aria-label="视图模式"
          value={mode}
          onValueChange={(next) => {
            if (next) setMode(next as ViewMode);
          }}
        >
          <SegmentedControlIndicator className="bt-segmented-indicator" />
          <SegmentedControlItem value="canvas" className="bt-segmented-item">
            <GitFork size={14} aria-hidden="true" />
            <span>画布</span>
          </SegmentedControlItem>
          <SegmentedControlItem value="split" className="bt-segmented-item">
            <Columns2 size={14} aria-hidden="true" />
            <span>分栏</span>
          </SegmentedControlItem>
          <SegmentedControlItem value="list" className="bt-segmented-item">
            <List size={14} aria-hidden="true" />
            <span>列表</span>
          </SegmentedControlItem>
        </SegmentedControl>

        {!!model.customCount && (
          <SegmentedControl
            className="bt-segmented"
            aria-label="聚焦范围"
            value={custom ? "custom" : "all"}
            onValueChange={(next) => {
              if (next) changeFocus(next);
            }}
          >
            <SegmentedControlIndicator className="bt-segmented-indicator" />
            <SegmentedControlItem value="all" className="bt-segmented-item">
              全部 {model.total}
            </SegmentedControlItem>
            <SegmentedControlItem value="custom" className="bt-segmented-item">
              自定义 {model.customCount}
            </SegmentedControlItem>
          </SegmentedControl>
        )}
      </div>

      <TreeSearch
        inputRef={searchRef}
        term={search}
        active={active}
        root={root}
        select={select}
        change={onSearch}
      />

      <div className="bt-actions">
        <Button
          size="sm"
          variant={panel === "仿真" ? "secondary" : "outline"}
          aria-pressed={panel === "仿真"}
          disabled={editing}
          onClick={() => openTool("仿真")}
        >
          <Play size={14} aria-hidden="true" />
          仿真
        </Button>

        <Button size="sm" disabled={editing || busy} onClick={onAdd}>
          <Plus size={14} aria-hidden="true" />
          新建规则
        </Button>

        <Menu
          onAction={(value) => {
            if (value === "history") openTool("历史");
            else if (value === "share") openTool("分享");
            else if (value === "import") openTool("导入");
            else if (value === "svg") onExport("svg");
            else if (value === "png") onExport("png");
          }}
        >
          <MenuTrigger
            render={<Button size="icon-sm" variant="ghost" aria-label="更多工具" />}
          >
            <Ellipsis size={16} aria-hidden="true" />
          </MenuTrigger>
          <MenuContent className="bt-menu" align="end" sideOffset={6}>
            <MenuItem value="history" className="bt-menu-item">
              <History size={14} aria-hidden="true" />
              版本历史
            </MenuItem>
            <MenuItem value="share" className="bt-menu-item" disabled={editing}>
              <Share2 size={14} aria-hidden="true" />
              分享规则
            </MenuItem>
            <MenuItem value="import" className="bt-menu-item" disabled={editing}>
              <Import size={14} aria-hidden="true" />
              导入规则
            </MenuItem>
            {mode !== "list" && (
              <>
                <MenuSeparator className="bt-menu-sep" />
                <MenuItem value="svg" className="bt-menu-item" disabled={!root}>
                  <Download size={14} aria-hidden="true" />
                  导出 SVG
                </MenuItem>
                <MenuItem value="png" className="bt-menu-item" disabled={!root}>
                  <Download size={14} aria-hidden="true" />
                  导出 PNG
                </MenuItem>
              </>
            )}
          </MenuContent>
        </Menu>
      </div>
    </header>
  );
}
