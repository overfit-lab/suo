import { useQuery } from "@tanstack/react-query";
import {
  api,
  type AutomationSnapshot,
  type CalendarSnapshot,
  type LibrarySnapshot,
  type ShellSnapshot,
  type WebSettingsSnapshot,
  type WorkSnapshot,
} from "./api";
import { queryKeys } from "./queryKeys";

export function useShell() {
  return useQuery({
    queryKey: queryKeys.shell(),
    queryFn: () => api<ShellSnapshot>("shell"),
  });
}

export function useWork(enabled = true) {
  return useQuery({
    queryKey: queryKeys.work(),
    queryFn: () => api<WorkSnapshot>("work"),
    enabled,
  });
}

export function useCalendar(enabled = true) {
  return useQuery({
    queryKey: queryKeys.calendar(),
    queryFn: () => api<CalendarSnapshot>("calendar"),
    enabled,
  });
}

export function useLibrary(enabled = true) {
  return useQuery({
    queryKey: queryKeys.library(),
    queryFn: () => api<LibrarySnapshot>("library"),
    enabled,
  });
}

export function useAutomation(enabled = true) {
  return useQuery({
    queryKey: queryKeys.automation(),
    queryFn: () => api<AutomationSnapshot>("automation"),
    enabled,
  });
}

export function useWebSettings(enabled = true) {
  return useQuery({
    queryKey: queryKeys.webSettings(),
    queryFn: () => api<WebSettingsSnapshot>("web-settings"),
    enabled,
  });
}
