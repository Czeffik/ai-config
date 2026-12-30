export const guidanceLimits = {
  files: 32,
  fileBytes: 16 * 1024,
  instructionBytes: 64 * 1024,
} as const;

const encoder = new TextEncoder();
export const utf8Bytes = (text: string) => encoder.encode(text).byteLength;
