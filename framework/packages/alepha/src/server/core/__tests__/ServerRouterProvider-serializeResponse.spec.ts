import { Alepha, z } from "alepha";
import { FileDetector } from "alepha/system";
import { describe, it } from "vitest";

import { ServerReply } from "../helpers/ServerReply.ts";
import { $action, ServerProvider } from "../index.ts";
import type { ServerRoute } from "../interfaces/ServerRequest.ts";
import { ServerRouterProvider } from "../providers/ServerRouterProvider.ts";
import { HttpClient } from "../services/HttpClient.ts";

class TestHttpClient extends HttpClient {
  public parseFileName(disposition: string): string | undefined {
    return this.fileNameOf(disposition);
  }
}

describe("ServerRouterProvider - serializeResponse", () => {
  const alepha = Alepha.create();
  const router = alepha.inject(ServerRouterProvider);
  const detector = alepha.inject(FileDetector);
  const httpClient = alepha.inject(TestHttpClient);
  const route = { schema: {} } as ServerRoute;

  it("should sanitize double quotes in filename", ({ expect }) => {
    const reply = new ServerReply();
    reply.body = new File(["data"], 'file"name.txt', {
      type: "text/plain",
    });

    router.serializeResponse(route, reply, "file");

    expect(reply.headers["content-disposition"]).toBe(
      'attachment; filename="file\\"name.txt"',
    );
  });

  it("should sanitize backslashes in filename", ({ expect }) => {
    const reply = new ServerReply();
    reply.body = new File(["data"], "path\\file.txt", {
      type: "text/plain",
    });

    router.serializeResponse(route, reply, "file");

    expect(reply.headers["content-disposition"]).toBe(
      'attachment; filename="path\\\\file.txt"',
    );
  });

  it("should strip newlines from filename to prevent header injection", ({
    expect,
  }) => {
    const reply = new ServerReply();
    reply.body = new File(["data"], "file\r\nX-Injected: true", {
      type: "text/plain",
    });

    router.serializeResponse(route, reply, "file");

    expect(reply.headers["content-disposition"]).toBe(
      'attachment; filename="fileX-Injected: true"',
    );
    expect(reply.headers["content-disposition"]).not.toContain("\r");
    expect(reply.headers["content-disposition"]).not.toContain("\n");
  });

  it("should strip ASCII control characters (0x00-0x1F, 0x7F) from filename", ({
    expect,
  }) => {
    const reply = new ServerReply();
    reply.body = new File(["data"], "re\x00po\x07rt\t\x1f\x7f.pdf", {
      type: "application/pdf",
    });

    router.serializeResponse(route, reply, "file");

    const header = reply.headers["content-disposition"] as string;
    expect(header).toBe('attachment; filename="report.pdf"');
    expect(() => new Headers({ "content-disposition": header })).not.toThrow();
    expect(detector.getFilenameFromContentDisposition(header)).toBe(
      "report.pdf",
    );
    expect(httpClient.parseFileName(header)).toBe("report.pdf");
  });

  it("should handle normal filenames", ({ expect }) => {
    const reply = new ServerReply();
    reply.body = new File(["data"], "report.pdf", {
      type: "application/pdf",
    });

    router.serializeResponse(route, reply, "file");

    expect(reply.headers["content-disposition"]).toBe(
      'attachment; filename="report.pdf"',
    );
    expect(reply.headers["content-type"]).toBe("application/pdf");
  });

  it("should emit RFC 5987 filename* and ASCII fallback for non-ASCII filenames", ({
    expect,
  }) => {
    const cases = [
      {
        name: "Capture d’écran.png",
        fallback: "Capture d_ecran.png",
      },
      {
        name: "Screenshot 2026-12-18 at 14.08.41\u202FPM.png",
        fallback: "Screenshot 2026-12-18 at 14.08.41 PM.png",
      },
      {
        name: "résumé.pdf",
        fallback: "resume.pdf",
      },
      {
        name: "日本語.txt",
        fallback: "___.txt",
      },
      {
        name: "🚀 report (v2)'s *final*.png",
        fallback: "_ report (v2)'s *final*.png",
      },
    ];

    for (const { name, fallback } of cases) {
      const reply = new ServerReply();
      reply.body = new File(["data"], name, {
        type: "application/octet-stream",
      });

      router.serializeResponse(route, reply, "file");

      const header = reply.headers["content-disposition"] as string;
      expect(header).toMatch(/^[\x20-\x7E]+$/);
      expect(header).toContain(`filename="${fallback}"`);
      expect(header).toContain("filename*=UTF-8''");
      expect(
        () => new Headers({ "content-disposition": header }),
      ).not.toThrow();
      expect(detector.getFilenameFromContentDisposition(header)).toBe(name);
      expect(httpClient.parseFileName(header)).toBe(name);
    }
  });

  it("should percent-encode RFC 5987 non-attr-char punctuation (', (, ), *)", ({
    expect,
  }) => {
    const reply = new ServerReply();
    reply.body = new File(["data"], "résumé (final)'s *copy*.pdf", {
      type: "application/pdf",
    });

    router.serializeResponse(route, reply, "file");

    const header = reply.headers["content-disposition"] as string;
    expect(header).toBe(
      `attachment; filename="resume (final)'s *copy*.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%28final%29%27s%20%2Acopy%2A.pdf`,
    );
    expect(detector.getFilenameFromContentDisposition(header)).toBe(
      "résumé (final)'s *copy*.pdf",
    );
    expect(httpClient.parseFileName(header)).toBe(
      "résumé (final)'s *copy*.pdf",
    );
  });

  it("should escape quotes and backslashes and strip control chars in non-ASCII filenames", ({
    expect,
  }) => {
    const reply = new ServerReply();
    reply.body = new File(["data"], 'résumé\x00 "v1"\\draft\r\n.pdf', {
      type: "application/pdf",
    });

    router.serializeResponse(route, reply, "file");

    const header = reply.headers["content-disposition"] as string;
    expect(header).toMatch(/^[\x20-\x7E]+$/);
    expect(header).toContain('filename="resume \\"v1\\"\\\\draft.pdf"');
    expect(() => new Headers({ "content-disposition": header })).not.toThrow();
    expect(detector.getFilenameFromContentDisposition(header)).toBe(
      'résumé "v1"\\draft.pdf',
    );
  });

  it("should not throw on unpaired UTF-16 surrogates in filename", ({
    expect,
  }) => {
    const reply = new ServerReply();
    reply.body = new File(["data"], "bad\uD800name.txt", {
      type: "text/plain",
    });

    router.serializeResponse(route, reply, "file");

    const header = reply.headers["content-disposition"] as string;
    expect(header).toMatch(/^[\x20-\x7E]+$/);
    expect(() => new Headers({ "content-disposition": header })).not.toThrow();
  });

  it("should round-trip non-ASCII and control-char filenames through handleWebRequest and toWebHeaders", async ({
    expect,
  }) => {
    const filenames = [
      "Capture d’écran.png",
      "Screenshot 2026-12-18 at 14.08.41\u202FPM.png",
      "résumé.pdf",
      "日本語🎉.txt",
      "clean\x00file\x1f.txt",
    ];

    class DownloadApp {
      download = $action({
        method: "GET",
        path: "/download/:index",
        schema: {
          params: z.object({ index: z.integer() }),
          response: z.file(),
        },
        handler: ({ params }) =>
          new File(["hello"], filenames[params.index], {
            type: "application/octet-stream",
          }),
      });
    }

    const app = Alepha.create().with(DownloadApp);
    const server = app.inject(ServerProvider);
    await app.start();

    try {
      for (let i = 0; i < filenames.length; i++) {
        const ev = {
          req: new Request(`http://localhost/api/download/${i}`),
          res: undefined as Response | undefined,
        };
        await server.handleWebRequest(ev);

        expect(ev.res).toBeDefined();
        expect(ev.res!.status).toBe(200);
        const disposition = ev.res!.headers.get("content-disposition");
        expect(disposition).toBeTruthy();

        const expectedName = filenames[i].replace(/[\x00-\x1F\x7F]/g, "");
        expect(detector.getFilenameFromContentDisposition(disposition)).toBe(
          expectedName,
        );
        expect(httpClient.parseFileName(disposition!)).toBe(expectedName);
        expect(await ev.res!.text()).toBe("hello");
      }
    } finally {
      await app.stop();
    }
  });
});
