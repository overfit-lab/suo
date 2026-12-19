export const meetingRule = {
  on: "calendar.meeting_soon",
  dedupeBy: ["event.meetingId", "event.startsAt"],
  root: {
    type: "selector",
    children: [
      {
        type: "sequence",
        children: [
          {
            type: "condition",
            path: "event.conflict",
            op: "eq",
            value: true,
          },
          { type: "agent", reason: "有撞会，请提出协调建议" },
        ],
      },
      {
        type: "sequence",
        children: [
          { type: "condition", path: "event.conflict", op: "eq", value: false },
          { type: "remind", template: "{{event.title}} 即将开始" },
        ],
      },
      { type: "remind", template: "{{event.title}} 即将开始，冲突状态待核实" },
    ],
  },
};
