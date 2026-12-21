import { $inject, Alepha, TooLateSubstitutionError } from "alepha";
import { describe, it } from "vitest";

describe("Alepha#with substitution", () => {
  it("should allow substitution", ({ expect }) => {
    class A {
      value = "a";
    }

    class M {
      a = $inject(A);
    }

    expect(
      Alepha.create()
        .with({
          provide: A,
          use: class extends A {
            value = "z";
          },
        })
        .inject(M).a.value,
    ).toBe("z");
  });

  class A {
    a = "a";
  }

  class B {
    a = "b";
  }

  class C {
    a = "c";
  }

  class M {
    a = $inject(A);
  }

  it("should allow optional substitution", ({ expect }) => {
    const T1 = Alepha.create().with(M);
    expect(T1.inject(M).a.a).toBe("a");

    const T2 = Alepha.create().with({
      provide: A,
      use: B,
    });
    expect(T2.inject(M).a.a).toBe("b");

    const T3 = Alepha.create();
    T3.with({
      provide: A,
      use: C,
      optional: true,
    });
    expect(T3.inject(M).a.a).toBe("c");

    const T4 = Alepha.create();
    T4.with(M);
    T4.with({
      provide: A,
      use: C,
      optional: true,
    });
    expect(T4.inject(M).a.a).toBe("a");
  });

  it("should reject substitution of already registered service", ({
    expect,
  }) => {
    const T5 = Alepha.create();
    T5.with(M);
    expect(() =>
      T5.with({
        provide: A,
        use: C,
        optional: false, // should throw, because the default is already set
      }),
    ).toThrow(TooLateSubstitutionError);
  });

  it("should construct the substitute with the arguments of the injection", ({
    expect,
  }) => {
    class Connection {
      channel: string;

      constructor(channel: string) {
        this.channel = channel;
      }
    }

    class OtherConnection extends Connection {}

    const alepha = Alepha.create().with({
      provide: Connection,
      use: OtherConnection,
    });

    const chat = alepha.inject(Connection, {
      lifetime: "transient",
      args: ["chat"],
    });
    const jobs = alepha.inject(Connection, {
      lifetime: "transient",
      args: ["jobs"],
    });

    expect(chat).toBeInstanceOf(OtherConnection);
    expect(chat.channel).toBe("chat");
    expect(jobs.channel).toBe("jobs");
  });
});
