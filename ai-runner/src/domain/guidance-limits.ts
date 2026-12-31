export const guidanceLimits = {
  files: 64,
  fileBytes: 512 * 1024,
  instructionBytes: 256 * 1024,
} as const;

const encoder = new TextEncoder();
export const utf8Bytes = (text: string) => encoder.encode(text).byteLength;
