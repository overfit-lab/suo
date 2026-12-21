import { useQuery } from "@tanstack/react-query";
import {
  api,
  query,
  type AutomationSnapshot,
  type CalendarSnapshot,
  type LibrarySnapshot,
  type ShellSnapshot,
  type WebSettingsSnapshot,
  type WorkSnapshot,
} from "./api";

export function useShell() {
  return useQuery({
    queryKey: ["shell"],
    queryFn: () => api<ShellSnapshot>("shell"),
  });
}

export function useWork(enabled = true) {
  return useQuery({
    queryKey: ["work"],
    queryFn: () => api<WorkSnapshot>("work"),
    enabled,
  });
}

export function useCalendar(enabled = true) {
  return useQuery({
    queryKey: ["calendar"],
    queryFn: () => api<CalendarSnapshot>("calendar"),
    enabled,
  });
}

export function useLibrary(enabled = true) {
  return useQuery({
    queryKey: ["library"],
    queryFn: () => api<LibrarySnapshot>("library"),
    enabled,
  });
}

export function useAutomation(enabled = true) {
  return useQuery({
    queryKey: ["automation"],
    queryFn: () => api<AutomationSnapshot>("automation"),
    enabled,
  });
}

export function useWebSettings(enabled = true) {
  return useQuery({
    queryKey: ["web-settings"],
    queryFn: () => api<WebSettingsSnapshot>("web-settings"),
    enabled,
  });
}

export function invalidate(...keys: readonly (readonly unknown[])[]) {
  for (const queryKey of keys) {
    void query.invalidateQueries({ queryKey });
  }
}
