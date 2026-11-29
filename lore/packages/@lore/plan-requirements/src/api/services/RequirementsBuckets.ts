import { $storage } from "alepha/api/files";

/**
 * The package's buckets (#E153), declared at boot like `WorkBuckets`.
 */
export class RequirementsBuckets {
  public static readonly EVIDENCE_BUCKET = "use-case-evidence";
  /**
   * One evidence file's cap, in megabytes, the bucket's and its upload
   * route's.
   */
  public static readonly EVIDENCE_MAX_SIZE_MB = 50;

  /**
   * Run evidence: screenshots and recordings. 50 MB a file: a quest's 10 MB
   * is too small for a video, and 50 stays under the 100 MB a Worker takes
   * in one request. Served as an attachment download, like every bucket.
   */
  public static readonly AVATAR_BUCKET = "persona-avatars";
  public static readonly AVATAR_MAX_SIZE_MB = 2;

  /**
   * A persona's picture (#Q4598): read by the project's members through the
   * files route, and by a public demo copy's visitors through the public
   * avatar route (#Q4605).
   */
  public readonly avatars = $storage({
    name: RequirementsBuckets.AVATAR_BUCKET,
    description: "Persona avatars",
    maxSize: RequirementsBuckets.AVATAR_MAX_SIZE_MB,
  });

  public readonly evidence = $storage({
    name: RequirementsBuckets.EVIDENCE_BUCKET,
    description: "Use case run evidence",
    maxSize: RequirementsBuckets.EVIDENCE_MAX_SIZE_MB,
  });
}
