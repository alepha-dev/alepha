import { closeSync, openSync } from "node:fs";

import { AlephaError } from "alepha";

/**
 * Low-level descriptor operations for {@link Descriptors}, substitutable in
 * unit tests without loading libc.
 */
export interface DescriptorOps {
  open?: (file: string, flags: string, mode: number) => number;
  dup2?: (oldfd: number, newfd: number) => number;
  close?: (fd: number) => void;
}

/**
 * Process-wide file descriptor plumbing, through libc.
 */
export class Descriptors {
  protected readonly open: (
    file: string,
    flags: string,
    mode: number,
  ) => number;
  protected readonly close: (fd: number) => void;
  protected dup2Fn?: (oldfd: number, newfd: number) => number;

  constructor(ops: DescriptorOps = {}) {
    this.open = ops.open ?? openSync;
    this.close = ops.close ?? closeSync;
    this.dup2Fn = ops.dup2;
  }

  /**
   * Load libc's `dup2` via `bun:ffi` when no custom `dup2` was provided.
   */
  public async init(): Promise<this> {
    if (!this.dup2Fn) {
      const { dlopen, FFIType } = await import("bun:ffi");
      const { dup2 } = dlopen(
        process.platform === "darwin"
          ? "/usr/lib/libSystem.B.dylib"
          : "libc.so.6",
        {
          dup2: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
        },
      ).symbols;
      this.dup2Fn = dup2;
    }
    return this;
  }

  /**
   * Make fd 1 and fd 2 append to `file` (created 0600).
   */
  public redirectOutput(file: string): void {
    const dup2 = this.dup2Fn;
    if (!dup2) {
      throw new AlephaError(
        "Descriptors.init() must be called before redirectOutput().",
      );
    }
    const fd = this.open(file, "a", 0o600);
    try {
      if (dup2(fd, 1) < 0) {
        throw new AlephaError(
          `Failed to redirect stdout to ${file}: dup2(${fd}, 1) returned < 0.`,
        );
      }
      if (dup2(fd, 2) < 0) {
        throw new AlephaError(
          `Failed to redirect stderr to ${file}: dup2(${fd}, 2) returned < 0.`,
        );
      }
    } finally {
      if (fd > 2) {
        this.close(fd);
      }
    }
  }
}
