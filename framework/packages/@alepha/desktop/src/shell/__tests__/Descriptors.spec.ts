import { AlephaError } from "alepha";
import { describe, it } from "vitest";

import { Descriptors } from "../native/Descriptors.ts";

describe("Descriptors", () => {
  it("does not close fd when open returns 0, 1, or 2 (closed stdio at launch)", ({
    expect,
  }) => {
    for (const fd of [0, 1, 2]) {
      const dup2Calls: Array<[number, number]> = [];
      const closed: number[] = [];
      const descriptors = new Descriptors({
        open: () => fd,
        dup2: (oldfd, newfd) => {
          dup2Calls.push([oldfd, newfd]);
          return newfd;
        },
        close: (closedFd) => void closed.push(closedFd),
      });

      descriptors.redirectOutput("/tmp/app.log");

      expect(dup2Calls).toEqual([
        [fd, 1],
        [fd, 2],
      ]);
      expect(closed).toEqual([]);
    }
  });

  it("closes fd when open returns a descriptor greater than 2", ({
    expect,
  }) => {
    const dup2Calls: Array<[number, number]> = [];
    const closed: number[] = [];
    const descriptors = new Descriptors({
      open: () => 5,
      dup2: (oldfd, newfd) => {
        dup2Calls.push([oldfd, newfd]);
        return newfd;
      },
      close: (closedFd) => void closed.push(closedFd),
    });

    descriptors.redirectOutput("/tmp/app.log");

    expect(dup2Calls).toEqual([
      [5, 1],
      [5, 2],
    ]);
    expect(closed).toEqual([5]);
  });

  it("throws AlephaError when dup2 returns < 0 and only closes fd > 2", ({
    expect,
  }) => {
    const closedHigh: number[] = [];
    const failStdout = new Descriptors({
      open: () => 7,
      dup2: (_oldfd, newfd) => (newfd === 1 ? -1 : newfd),
      close: (fd) => void closedHigh.push(fd),
    });
    expect(() => failStdout.redirectOutput("/tmp/app.log")).toThrow(
      AlephaError,
    );
    expect(closedHigh).toEqual([7]);

    const closedLow: number[] = [];
    const failStderr = new Descriptors({
      open: () => 1,
      dup2: (_oldfd, newfd) => (newfd === 2 ? -1 : newfd),
      close: (fd) => void closedLow.push(fd),
    });
    expect(() => failStderr.redirectOutput("/tmp/app.log")).toThrow(
      AlephaError,
    );
    expect(closedLow).toEqual([]);
  });
});
