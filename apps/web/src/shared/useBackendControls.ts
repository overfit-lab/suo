import { useQuery } from "@tanstack/react-query";
import { effortLabels } from "../../../../packages/contracts/labels.ts";
import { transportOf } from "../../../../packages/contracts/models.ts";
import type { Controls } from "../../../../packages/runtimes/options.ts";
import { api } from "../api/api";
import { queryKeys } from "../api/queryKeys";

export function useBackendControls(
  backend: string,
  currentModel = "",
  currentEffort = "",
) {
  const isExternal = !!backend && transportOf(backend) !== "pi";
  const options = useQuery({
    queryKey: queryKeys.options(
      "backend",
      backend,
      isExternal ? currentModel : "",
    ),
    queryFn: () =>
      api<Controls>(
        "conversations/new/options?" +
          new URLSearchParams({
            backend,
            ...(isExternal && currentModel ? { model: currentModel } : {}),
          }),
      ),
    enabled: !!backend,
    staleTime: 300000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const loading = !!backend && options.isPending;
  const modelGroup = isExternal ? options.data?.model : undefined;
  const modelSupported = !!modelGroup && (modelGroup.options?.length ?? 0) > 0;
  const modelItems = modelSupported
    ? [
        { value: "", label: "助手默认" },
        ...(modelGroup.options || [])
          .filter((item) => item.value !== "")
          .map(({ value, name }) => ({ value, label: name || value })),
      ]
    : [];
  const modelValue =
    modelSupported && modelItems.some((item) => item.value === currentModel)
      ? currentModel
      : "";

  const effortGroup = options.data?.effort;
  const effortSupported =
    !!effortGroup && (effortGroup.options?.length ?? 0) > 0;
  const effortItems = effortSupported
    ? [
        { value: "", label: "模型默认" },
        ...(effortGroup.options || [])
          .filter((item) => item.value !== "")
          .map(({ value, name }) => ({
            value,
            label: effortLabels[value] || name || value,
          })),
      ]
    : [];
  const effortValue =
    effortSupported && effortItems.some((item) => item.value === currentEffort)
      ? currentEffort
      : "";

  return {
    isExternal,
    loading,
    modelSupported,
    modelItems,
    modelValue,
    effortSupported,
    effortItems,
    effortValue,
  };
}
