import type { BigIntStats } from "node:fs";

/**
 * File identity (dev + ino) must come from `{ bigint: true }` stats. NTFS/ReFS file ids exceed 2^53, so a plain Number
 * stat collapses neighbouring MFT records onto one ino (measured: two files read the same Number ino, bigint gave ...916
 * vs ...917) and an identity swap goes unnoticed. With a bigint stat `===` compares exactly. nlink, size, mode and the
 * time fields are bigint too in that stat: convert deliberately (`Number(st.nlink)`, `st.nlink !== 1n`). Twin of
 * scripts/lib/file-identity.js (parity test: tests/integration/file-identity.test.ts).
 */
export const BIGINT = { bigint: true } as const;
export type FileIdentity = Pick<BigIntStats, "dev" | "ino">;
export const sameFileId = (a: FileIdentity, b: FileIdentity): boolean => a.dev === b.dev && a.ino === b.ino;
/** A stable string key (Set/Map member) for a bigint stat; never build one from a Number stat. */
export const fileKey = (st: FileIdentity): string => st.dev + ":" + st.ino;
