export interface MessagePosition {
  top: number;
  bottom: number;
}

export interface TimelineViewport {
  top: number;
  bottom: number;
  atTop: boolean;
  atBottom: boolean;
}

export function activeTimelineIndex(
  positions: MessagePosition[],
  viewport: TimelineViewport,
): number {
  if (!positions.length) return -1;
  if (viewport.atBottom) return positions.length - 1;
  if (viewport.atTop) return 0;
  const anchor = (viewport.top + viewport.bottom) / 2;
  let index = 0;
  for (let i = 0; i < positions.length; i++)
    if (positions[i].top <= anchor) index = i;
  return index;
}
