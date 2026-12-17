import { bundleFromJSON } from "@sigstore/bundle";
import { TrustedRoot } from "@sigstore/protobuf-specs";
import { toSignedEntity, toTrustMaterial, Verifier } from "@sigstore/verify";
import { AlephaError } from "alepha";

import trustedRoot from "./sigstoreTrustedRoot.json" with { type: "json" };

export interface ProvenanceSubject {
  /** The package, `@alepha/bay`. */
  name: string;
  version: string;
  /** The registry's `dist.integrity`, `sha512-<base64>`. */
  integrity: string;
}

export interface AttestationList {
  attestations?: Array<{ predicateType?: string; bundle?: unknown }>;
}

/**
 * Checks a package's npm provenance: the Sigstore bundle npm keeps for it is
 * verified against the public-good Sigstore trust root (Fulcio certificate,
 * Rekor entry, signature), then its statement must name this exact tarball
 * and have been signed by {@link Provenance.BAY_PROVENANCE}'s workflow.
 *
 * The trust root is embedded (`sigstoreTrustedRoot.json`, from
 * `sigstore/root-signing`), not fetched over TUF: a Bay release carries the
 * root it trusts, and a rotation ships in the next one.
 *
 * Every failure throws. There is no "no attestation, carry on".
 */
export class Provenance {
  /**
   * Who may have built a Bay: the release workflow of the Alepha repository,
   * on GitHub Actions. Any other signer (a fork, another workflow, a laptop) is
   * refused, however valid its signature.
   */
  public static readonly BAY_PROVENANCE = {
    repository: "https://github.com/alepha-dev/alepha",
    workflow: ".github/workflows/release.yml",
    issuer: "https://token.actions.githubusercontent.com",
  } as const;

  public static readonly SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";

  protected verifier?: Verifier;

  public verify(subject: ProvenanceSubject, list: AttestationList): void {
    const attestation = list.attestations?.find(
      (it) => it.predicateType === Provenance.SLSA_PROVENANCE_V1,
    );
    if (!attestation?.bundle) {
      throw new AlephaError(
        `${subject.name}@${subject.version} has no SLSA provenance on the registry: refusing it`,
      );
    }

    let statement: InTotoStatement;
    try {
      statement = this.verifyBundle(attestation.bundle);
    } catch (error) {
      throw new AlephaError(
        `${subject.name}@${subject.version}'s provenance does not verify: ${(error as Error).message}`,
      );
    }

    this.checkStatement(subject, statement);
  }

  /**
   * Verify a Sigstore bundle's signature, certificate chain, transparency
   * log entry and signer identity; return the in-toto statement it signs.
   */
  protected verifyBundle(json: unknown): InTotoStatement {
    const bundle = bundleFromJSON(json);
    this.trust().verify(toSignedEntity(bundle), {
      subjectAlternativeName: new RegExp(
        `^${Provenance.escape(Provenance.BAY_PROVENANCE.repository)}/${Provenance.escape(Provenance.BAY_PROVENANCE.workflow)}@`,
      ),
      extensions: { issuer: Provenance.BAY_PROVENANCE.issuer },
    });
    if (bundle.content.$case !== "dsseEnvelope") {
      throw new AlephaError("the provenance is not a DSSE envelope");
    }
    return JSON.parse(
      Buffer.from(bundle.content.dsseEnvelope.payload).toString("utf8"),
    ) as InTotoStatement;
  }

  protected checkStatement(
    subject: ProvenanceSubject,
    statement: InTotoStatement,
  ): void {
    const fail = (why: string) => {
      throw new AlephaError(
        `${subject.name}@${subject.version}'s provenance ${why}: refusing it`,
      );
    };
    if (statement.predicateType !== Provenance.SLSA_PROVENANCE_V1) {
      fail(`is a ${statement.predicateType}, not SLSA provenance`);
    }
    // npm writes a scoped name percent-encoded, as the purl spec asks
    // (`pkg:npm/%40alepha/bay@1.2.0`): compare decoded names.
    const purl = `pkg:npm/${subject.name}@${subject.version}`;
    const named = statement.subject?.find(
      (it) => Provenance.decodePurl(it.name) === purl,
    );
    if (!named) {
      fail(`is for another package (${purl} not among its subjects)`);
    }
    const want = Provenance.integrityHex(subject.integrity);
    if (!want || named?.digest?.sha512 !== want) {
      fail("names another tarball than the one the registry serves");
    }
    const workflow =
      statement.predicate?.buildDefinition?.externalParameters?.workflow;
    if (
      workflow?.repository !== Provenance.BAY_PROVENANCE.repository ||
      workflow?.path !== Provenance.BAY_PROVENANCE.workflow
    ) {
      fail(
        `was built by ${workflow?.repository ?? "?"} ${workflow?.path ?? "?"}, not ${Provenance.BAY_PROVENANCE.repository} ${Provenance.BAY_PROVENANCE.workflow}`,
      );
    }
  }

  protected trust(): Verifier {
    this.verifier ??= new Verifier(
      toTrustMaterial(TrustedRoot.fromJSON(trustedRoot)),
      { tlogThreshold: 1, ctlogThreshold: 1 },
    );
    return this.verifier;
  }

  /** `sha512-<base64>` as lowercase hex, or undefined for anything else. */
  public static integrityHex(integrity: string): string | undefined {
    const match = /^sha512-([A-Za-z0-9+/=]+)$/.exec(integrity.trim());
    if (!match?.[1]) return undefined;
    return Buffer.from(match[1], "base64").toString("hex");
  }

  protected static escape(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }

  /** A purl with its percent-encoding undone, or itself when it is malformed. */
  protected static decodePurl(name: string | undefined): string | undefined {
    try {
      return name === undefined ? name : decodeURIComponent(name);
    } catch {
      return name;
    }
  }
}

export interface InTotoStatement {
  predicateType?: string;
  subject?: Array<{ name?: string; digest?: { sha512?: string } }>;
  predicate?: {
    buildDefinition?: {
      externalParameters?: {
        workflow?: { repository?: string; path?: string };
      };
    };
  };
}
