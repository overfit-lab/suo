import { Input } from "./components/ui/input";
import { useId, useState, type ReactNode } from "react";
import { Circle, ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "./components/ui/command";

export function SettingsGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <div className="settings-group" role="group" aria-labelledby={heading}>
      <h3 id={heading}>{title}</h3>
      <Card className="settings-card gap-0 py-0 shadow-none">{children}</Card>
    </div>
  );
}
export function SettingRow({
  title,
  note,
  children,
  stack = false,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
  stack?: boolean;
}) {
  return (
    <div className={"setting-row" + (stack ? " stacked" : "")}>
      <div className="setting-label">
        {title}
        {note && <small>{note}</small>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}
export function SettingLink({
  title,
  icon,
  status,
  onClick,
}: {
  title: string;
  icon?: ReactNode;
  status?: ReactNode;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      aria-label={title}
      className="setting-link"
      onClick={onClick}
    >
      {icon}
      <span className="setting-link-title">{title}</span>
      {status && <span className="setting-status">{status}</span>}
      <ChevronRight aria-hidden />
    </Button>
  );
}
export type Option = { value: string; label: string; disabled?: boolean };
interface ChoiceProps {
  label: string;
  value: string;
  options: Option[];
  change: (value: string) => void;
  placeholder?: string;
  searchable?: boolean;
  disabled?: boolean;
  trigger?: ReactNode;
}
export function Choice({
  label,
  value,
  options,
  change,
  placeholder = "请选择",
  searchable = false,
  disabled = false,
  trigger,
}: ChoiceProps) {
  const [open, setOpen] = useState(false);
  const current = options.find((item) => item.value === value)?.label;
  if (searchable)
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {trigger ?? (
            <Button
              className="search-choice"
              role="combobox"
              aria-expanded={open}
              aria-label={label}
              title={current}
              variant="outline"
              disabled={disabled || options.length === 0}
            >
              <span className="truncate">{current || placeholder}</span>
              <ChevronDown aria-hidden />
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent
          className="choice-popover p-0"
          align={trigger ? "start" : "end"}
          collisionPadding={12}
        >
          <Command label={label} defaultValue={value}>
            <CommandInput
              aria-label={"搜索" + label}
              placeholder={label === "使用的模型" ? "搜索模型" : "搜索" + label}
            />
            <CommandList>
              <CommandEmpty>没有匹配项</CommandEmpty>
              {options.map((item) => (
                <CommandItem
                  key={item.value}
                  value={item.value}
                  keywords={[item.label]}
                  disabled={item.disabled}
                  onSelect={() => {
                    setOpen(false);
                    if (item.value !== value) change(item.value);
                  }}
                >
                  <span>{item.label}</span>
                  <Circle
                    aria-hidden
                    className={
                      "ml-auto mr-1 size-2 fill-current shrink-0 text-secondary-foreground " +
                      (value === item.value ? "" : "invisible")
                    }
                  />
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    );
  return (
    <Select
      value={value}
      onValueChange={change}
      disabled={disabled || !options.length}
    >
      <SelectTrigger aria-label={label} title={current}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent position="popper" align="end" collisionPadding={12}>
        {options.map((item) => (
          <SelectItem
            key={item.value}
            value={item.value}
            disabled={item.disabled}
          >
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function PreferenceInput({
  label,
  value = "",
  hint,
  save,
}: {
  label: string;
  value?: string;
  hint: string;
  save: (value: string) => Promise<void>;
}) {
  return (
    <Input
      key={value}
      aria-label={label}
      maxLength={159}
      autoComplete="off"
      placeholder={hint}
      defaultValue={value}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          e.currentTarget.value = value;
        }
        if (["Enter", "Escape"].includes(e.key)) e.currentTarget.blur();
      }}
      onBlur={async (e) => {
        const el = e.currentTarget;
        el.value = el.value.trim();
        if (el.value !== value)
          try {
            await save(el.value);
          } catch {
            el.value = value;
          }
      }}
    />
  );
}
