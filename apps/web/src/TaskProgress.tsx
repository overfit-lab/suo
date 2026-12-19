import { useQuery } from "@tanstack/react-query";
import { api, type Item, type Snapshot, timestamp } from "./api";
import { Progress, Usage } from "./Activity";
import type { Activity } from "../../../packages/contracts/activity";
export function TaskProgress({
  task,
  data,
  current = false,
}: {
  task: Item;
  data: Snapshot;
  current?: boolean;
}) {
  const { data: runs, isError } = useQuery({
    queryKey: ["taskActivity", task.id],
    queryFn: () =>
      api<{ id: string; attempt: string; activity: Activity }[]>(
        "tasks/" + task.id + "/activity",
      ),
    enabled: !!task.targetChat,
  });
  if (isError) return <p>读取操作进度失败</p>;
  return runs
    ?.filter((run) => !current || run.attempt === task.runId)
    .map(({ id, activity, attempt }) => (
      <div key={id}>
        {task.attempt > 1 && (
          <small>
            {timestamp(activity.created, data.preferences.timezone)}
          </small>
        )}
        <Progress
          pending={
            data.approvals.find(
              (row) =>
                row.details?.runId === id || row.details?.runId === attempt,
            )?.title
          }
          data={data}
          activity={activity}
          live={activity.status === "running"}
        />
        <Usage usage={activity.usage} />
      </div>
    ));
}
