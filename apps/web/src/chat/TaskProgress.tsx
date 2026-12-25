import { useQuery } from "@tanstack/react-query";
import { api, type Item, type ShellSnapshot, timestamp } from "../api/api";
import { Progress, Usage } from "../activity/Activity";
import type { Activity } from "../../../../packages/contracts/activity";
import { queryKeys } from "../api/queryKeys";
export function TaskProgress({
  task,
  data,
}: {
  task: Item;
  data: ShellSnapshot;
}) {
  const { data: runs, isError } = useQuery({
    queryKey: queryKeys.taskActivity(task.id),
    queryFn: () =>
      api<{ id: string; attempt: string; activity: Activity }[]>(
        "tasks/" + task.id + "/activity",
      ),
    enabled: !!task.id,
  });
  if (isError) return <p>读取操作进度失败</p>;
  return runs?.map(({ id, activity, attempt }) => (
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
