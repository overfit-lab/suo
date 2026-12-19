import { Fragment, type ComponentProps, type ReactNode } from "react";
import { Button } from "./ui/button";
import { Tooltip, TooltipTrigger, TooltipContent } from "./ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "./ui/dropdown-menu";

export function RadioMenu({
  children,
  label,
  value,
  options,
  change,
  align = "start",
}: {
  children: ReactNode;
  label: string;
  value: string;
  options: {
    value: string;
    label: string;
    group?: string;
    description?: string | null;
    disabled?: boolean;
  }[];
  change: (value: string) => void;
  align?: "start" | "end";
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        className="menu radio-menu"
        aria-label={label}
        align={align}
        collisionPadding={10}
        sideOffset={6}
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next !== value) change(next);
          }}
        >
          {options.map((item, index) => (
            <Fragment key={item.value}>
              {item.group && item.group !== options[index - 1]?.group && (
                <DropdownMenuLabel className="menu-heading">
                  {item.group}
                </DropdownMenuLabel>
              )}
              <DropdownMenuRadioItem
                value={item.value}
                disabled={item.disabled}
                aria-label={item.label}
              >
                {item.description ? (
                  <span className="radio-description">
                    {item.label}
                    <small>{item.description}</small>
                  </span>
                ) : (
                  <span className="radio-label">{item.label}</span>
                )}
              </DropdownMenuRadioItem>
            </Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function IconButton({
  label,
  children,
  ...props
}: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
export type MenuItem = {
  heading?: string;
  id?: string;
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  danger?: boolean;
};
export function Dropdown({
  items,
  children,
  className = "",
  align = "end",
}: {
  items: MenuItem[];
  children: ReactNode;
  className?: string;
  align?: "start" | "end";
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        collisionPadding={10}
        sideOffset={6}
        className={`menu ${className}`}
        align={align}
      >
        {items.map((item) => (
          <Fragment key={item.id || item.label}>
            {item.heading && (
              <DropdownMenuLabel className="menu-heading">
                {item.heading}
              </DropdownMenuLabel>
            )}
            <DropdownMenuItem
              variant={item.danger ? "destructive" : "default"}
              onSelect={item.onClick}
            >
              {item.icon}
              <span className="min-w-0">{item.label}</span>
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
