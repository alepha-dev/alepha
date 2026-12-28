import {
  type IdentitySheetName,
  IdentitySheetProvider,
  type IdentitySheetResult,
} from "./IdentitySheetProvider.ts";

/**
 * A phone whose sheets a spec answers.
 */
export class MemoryIdentitySheetProvider extends IdentitySheetProvider {
  public names: IdentitySheetName[] = ["apple", "google"];
  public shown: Array<{ name: IdentitySheetName; nonce: string }> = [];
  public answer: (
    name: IdentitySheetName,
    nonce: string,
  ) => Promise<IdentitySheetResult | "cancelled" | "unavailable"> = async () =>
    "cancelled";

  public override async available(): Promise<IdentitySheetName[]> {
    return this.names;
  }

  public override async show(
    name: IdentitySheetName,
    nonce: string,
  ): Promise<IdentitySheetResult | "cancelled" | "unavailable"> {
    this.shown.push({ name, nonce });
    return this.answer(name, nonce);
  }
}
