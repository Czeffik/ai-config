import { z } from "zod";

export const relativePath = z
  .string()
  .regex(/^[A-Za-z0-9._/-]+$/)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path
        .split("/")
        .some((part) => part === ".." || part === "." || part === ""),
  );
