import { $hook, $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import {
  type ServerRequest,
  type ServerRoute,
  ServerMultipartProvider,
} from "alepha/server";
import {
  type MultipartCap,
  MultipartCapProvider,
} from "alepha/server/multipart";

import { FileController } from "../controllers/FileController.ts";
import { DEFAULT_STORAGE, FileService } from "../services/FileService.ts";
import { FileSettings } from "../services/FileSettings.ts";

/**
 * Lets the targeted `$storage` decide how many bytes a request may carry.
 *
 * This is what makes `$storage({ maxSize })` mean what it says. Before, the
 * declaration could only ever tighten an application-wide ceiling it knew
 * nothing about, so a bucket asking for 100 MB was silently held at 5 - a
 * promise the framework could not keep, and one nothing reported.
 *
 * The bucket is known **before** the body is read, because it arrives in the
 * URL. That is the whole reason a per-destination budget is possible at all:
 * by the time the first byte lands, where it is going has already been decided.
 */
export class StorageMultipartCapProvider {
  protected readonly files = $inject(FileService);
  protected readonly alepha = $inject(Alepha);
  protected readonly caps = $inject(MultipartCapProvider);
  protected readonly settings = $inject(FileSettings);
  protected readonly log = $logger();

  /**
   * Joins the registry rather than replacing it.
   *
   * Substituting `MultipartCapProvider` was the first attempt and it cannot
   * work: the server resolves it while registering, and this module usually
   * loads afterwards, the container refuses the late substitution, loudly and
   * correctly. Adding a resolver has no such ordering constraint.
   */
  public readonly register = $hook({
    on: "configure",
    handler: () => {
      this.caps.use((request, route) => this.resolve(request, route));
    },
  });

  /**
   * Loads the `api.files` parameter before the transport sizes an upload.
   *
   * {@link StorageMultipartCapProvider.resolve} is synchronous, so it reads
   * the parameter's cache, and on serverless a fresh isolate's cache is the
   * compiled default until something loads it: an operator who raised a
   * storage's limit would see the first large upload refused at the old one.
   * Ahead of `ServerMultipartProvider`'s hook, and only for the upload route:
   * every other request returns nothing and stays in the same turn. After the
   * first load the promise is the parameter's cache, no query.
   */
  public readonly preload = $hook({
    on: "server:request:before",
    before: [ServerMultipartProvider],
    handler: ({ route }) => {
      if (!this.owns(route)) {
        return;
      }
      return this.settings.load().then(() => undefined);
    },
  });

  /**
   * The query parameter carrying the destination.
   *
   * Matches what `FileController.uploadFile` reads, so the budget and the
   * bucket cannot disagree, a request whose bytes are checked against one
   * bucket and stored in another is a bug that only shows up at the size
   * boundary, which is the worst place to find one.
   */
  protected static readonly BUCKET_PARAM = "bucket";

  /**
   * Answers only for the framework's own upload route.
   *
   * ⚠️ Deliberately narrow. This resolver keys on a query parameter, which the
   * caller controls: answering for every route would let any request name the
   * largest bucket the application declares and claim its budget. Scoping to
   * the route that actually stores by bucket keeps the parameter meaningful
   * where it is honoured and inert everywhere else.
   */
  public resolve(
    request: ServerRequest,
    route: ServerRoute,
  ): MultipartCap | undefined {
    if (!this.owns(route)) {
      return undefined;
    }

    // No `bucket` means the default storage: that is where `FileService`
    // stores the upload, so that is whose budget applies.
    const name = this.bucketOf(request) ?? DEFAULT_STORAGE;

    try {
      // `storage.maxSize`, not `options.maxSize`: the declared value *or* the
      // documented default. Reading the raw option meant an undeclared bucket
      // answered nothing and fell through to the application-wide ceiling,
      // half of what `$storage` promises, and silently.
      const { maxSize } = this.files.storage(name);
      // `$storage` speaks megabytes, it is a declaration a human writes, and
      // everything below this line speaks bytes. One conversion, in the one
      // place that bridges the two vocabularies.
      return { maxFileBytes: maxSize * 1024 * 1024 };
    } catch {
      // An unknown bucket is not this provider's refusal to make: the upload
      // handler answers 404 for it with a message that says so. Deciding a
      // budget here would only change *which* error the caller sees.
      return undefined;
    }
  }

  /**
   * Whether this route is the upload action, and not merely shaped like it.
   *
   * Asked of the action itself, its method and its resolved path, prefix
   * included, rather than of the path's spelling. `endsWith("/files")` was the
   * first answer and it claimed routes this provider has no business claiming:
   * any application's `POST /api/projects/:id/files` matched, and so did the
   * listing on `GET /api/files`. On a `z.file()` route that mistake is not
   * cosmetic, the granted budget is memory, spent before `$secure` runs.
   *
   * Reading it from the action also means a change of URL cannot leave the two
   * disagreeing, which a literal here would have allowed.
   *
   * The controller is resolved here, on use, and never held as a field: a
   * field would make it injected by a boot service, so it could never be a
   * pure controller created on its first request (#Q3397).
   */
  protected owns(route: ServerRoute): boolean {
    const upload = this.alepha.inject(FileController).uploadFile.route;
    return route.method === upload.method && route.path === upload.path;
  }

  protected bucketOf(request: ServerRequest): string | undefined {
    const value = (request.query as Record<string, unknown> | undefined)?.[
      StorageMultipartCapProvider.BUCKET_PARAM
    ];
    return typeof value === "string" && value.length > 0 ? value : undefined;
  }
}
