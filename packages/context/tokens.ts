// Approximate mixed CJK and ASCII text before the provider reports actual usage.
export const bytesPerToken = 3;
export const textTokens = (text: string) =>
  Math.ceil(Buffer.byteLength(text) / bytesPerToken);
