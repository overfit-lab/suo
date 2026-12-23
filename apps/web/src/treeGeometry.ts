export const CARD_W = 196;
export const CARD_H = 58;
export const ATOM_W = 112;
export const ATOM_H = 82;

export const ATOM_HIT = { x: -55, y: -46, width: 110, height: 94 } as const;
export const forceBounds = { width: 122, height: 94 } as const;

export const CARD_ICON_W = 52;
export const CARD_TEXT_PAD = 12;
export const CARD_TEXT_X = -CARD_W / 2 + CARD_ICON_W;

export const CARD_TEXT_CLIP = {
  x: CARD_TEXT_X,
  y: -CARD_H / 2,
  width: CARD_W - CARD_ICON_W - CARD_TEXT_PAD,
  height: CARD_H,
} as const;

export const CARD_TITLE_CLIP = {
  x: CARD_TEXT_X,
  y: -CARD_H / 2,
  width: CARD_W - CARD_ICON_W - 24,
  height: CARD_H / 2 + 6,
} as const;
