import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  ConversationIdle,
  type Conversation,
  type Harness,
  type SettledSubmissionRecord,
  type Submission,
  type SubmissionRecord,
} from "@earendil-works/pi-durable";
import { uid } from "../storage/index.ts";
import type { Request } from "./index.ts";

function isPlaced(input: SubmissionRecord) {
  return input.type === "input" && input.entry !== undefined;
}

export async function waitForPiInputs(
  harness: Harness,
  root: Conversation,
  initial: Submission,
  onSteer: Request["onSteer"],
) {
  if (!onSteer) return initial.wait(context);

  const placements = new Map<string, () => void>();
  const pending: Promise<void>[] = [];
  let failure: unknown;
  let unanswered: SettledSubmissionRecord | undefined;

  function track(work: Promise<void>) {
    pending.push(
      work.catch((error) => {
        failure ??= error;
      }),
    );
  }

  const observation = harness.observeCommits({
    advance({ changes }) {
      if (!placements.size) return;
      for (const change of changes) {
        if (change.type !== "submission") continue;
        const input = change.value;
        if (!input.requestId || !isPlaced(input)) continue;
        const consumed = placements.get(input.requestId);
        if (consumed) {
          placements.delete(input.requestId);
          track(Promise.resolve().then(consumed));
        }
      }
    },
    end() {},
  });

  async function submit(text: string, consumed: () => void) {
    const requestId = uid("steer");
    placements.set(requestId, consumed);
    try {
      const steer = await root.submit(
        {
          type: "input",
          content: text,
          requestId,
          whenBusy: "steer",
          whenIdle: "reject",
        },
        context,
      );
      const result = await steer.wait(context);
      if (result.status === "unanswered" && isPlaced(result))
        unanswered ??= result;
    } catch (error) {
      if (!(error instanceof ConversationIdle)) throw error;
    } finally {
      placements.delete(requestId);
    }
  }

  try {
    onSteer((text, consumed) => track(submit(text, consumed)));
    const result = await initial.wait(context);
    for (const work of pending) await work;
    if (failure) throw failure;
    if (result.status !== "done") return result;
    return unanswered ?? result;
  } finally {
    observation.detach();
  }
}
