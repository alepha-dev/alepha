import { describe, it } from "vitest";

import {
  caretIndex,
  countryName,
  editPhone,
  flagOf,
  isPhonePossible,
  phoneCountries,
  phoneCountry,
  searchCountries,
  splitPhone,
  typePhone,
} from "../phoneNumbers.ts";

describe("reading what is typed", () => {
  it("lays a national number out and hands E.164", ({ expect }) => {
    expect(typePhone("0612345678", "FR")).toEqual({
      country: "FR",
      national: "6 12 34 56 78",
      value: "+33612345678",
    });
    expect(typePhone("06123", "FR").national).toBe("6 12 3");
    expect(typePhone("415 555 2671", "US").value).toBe("+14155552671");
  });

  it("keeps the leading 0 where it is part of the number", ({ expect }) => {
    expect(typePhone("0612345678", "IT").value).toBe("+390612345678");
  });

  it("keeps a lone trunk 0 on screen, and blank stays blank", ({ expect }) => {
    expect(typePhone("0", "FR")).toEqual({
      country: "FR",
      national: "0",
      value: "",
    });
    expect(typePhone("", "FR").value).toBe("");
  });

  it("switches the country on a calling code", ({ expect }) => {
    expect(typePhone("+32 470 12 34 56", "FR")).toEqual({
      country: "BE",
      national: "470 12 34 56",
      value: "+32470123456",
    });
    expect(typePhone("0032470123456", "FR").country).toBe("BE");
    expect(typePhone("+44 7400 123456", "FR").country).toBe("GB");
    expect(typePhone("+1 415 555 2671", "FR").country).toBe("US");
    expect(typePhone("+1 415 555 2671", "CA").country).toBe("CA");
    expect(typePhone("+3", "FR")).toEqual({
      country: "FR",
      national: "+3",
      value: "+3",
    });
  });
});

describe("opening a stored value", () => {
  it("splits E.164, and reads a number stored without its code", ({
    expect,
  }) => {
    expect(splitPhone("+33612345678", "US")).toEqual({
      country: "FR",
      national: "6 12 34 56 78",
      value: "+33612345678",
    });
    expect(splitPhone("06 12 34 56 78", "FR").value).toBe("+33612345678");
    expect(splitPhone("", "BE").country).toBe("BE");
  });

  it("reads back an incomplete number as it was typed", ({ expect }) => {
    const typed = typePhone("6", "FR");
    expect(splitPhone(typed.value, "US")).toEqual(typed);
  });

  it("shows what nobody can read as it is", ({ expect }) => {
    expect(splitPhone("ask the desk", "FR")).toEqual({
      country: "FR",
      national: "ask the desk",
      value: "ask the desk",
    });
  });
});

describe("editing the number", () => {
  it("takes the digit beside a deleted space", ({ expect }) => {
    const back = editPhone("6 12 34 56 78", "6 1234 56 78", 4, false, "FR");
    expect(back.typing.value).toBe("+3361345678");
    expect(back.caretDigits).toBe(2);
    const next = editPhone("6 12 34 56 78", "6 1234 56 78", 4, true, "FR");
    expect(next.typing.value).toBe("+3361245678");
  });

  it("lets a number pasted with its code replace what is there", ({
    expect,
  }) => {
    const pasted = editPhone("6 25", "6 25+32 470 12 34 56", 20, false, "FR");
    expect(pasted.typing).toMatchObject({
      country: "BE",
      value: "+32470123456",
    });
  });

  it("types a number with its code from an empty field, digit by digit", ({
    expect,
  }) => {
    let typing = typePhone("", "FR");
    let caret = 0;
    for (const key of "+32470123456") {
      const text =
        typing.national.slice(0, caret) + key + typing.national.slice(caret);
      const edit = editPhone(
        typing.national,
        text,
        caret + 1,
        false,
        typing.country,
      );
      typing = edit.typing;
      caret = caretIndex(typing.national, edit.caretDigits);
    }
    expect(typing).toEqual({
      country: "BE",
      national: "470 12 34 56",
      value: "+32470123456",
    });
  });

  it("puts the caret after the same digits", ({ expect }) => {
    expect(caretIndex("6 12 34", 3)).toBe(4);
    expect(caretIndex("6 12", 0)).toBe(0);
    expect(caretIndex("+", 0)).toBe(1);
  });
});

describe("isPhonePossible", () => {
  it("refuses a length the country does not use", ({ expect }) => {
    expect(isPhonePossible("+33612345678", "US")).toBe(true);
    expect(isPhonePossible("06 12 34 56 78", "FR")).toBe(true);
    expect(isPhonePossible("+3312", "FR")).toBe(false);
    expect(isPhonePossible("+336123456789012", "FR")).toBe(false);
    expect(isPhonePossible("+3", "FR")).toBe(false);
    expect(isPhonePossible("", "FR")).toBe(true);
  });
});

describe("the country list", () => {
  const codes = (lang: string, query: string) =>
    searchCountries(phoneCountries(lang), query).map((entry) => entry.code);

  it("names the countries in the reader's language", ({ expect }) => {
    const all = phoneCountries("fr");
    expect(all.find((entry) => entry.code === "DE")).toEqual({
      code: "DE",
      dial: "+49",
      flag: "🇩🇪",
      name: "Allemagne",
      main: true,
    });
    expect(countryName("DE", "en")).toBe("Germany");
    expect(flagOf("be")).toBe("🇧🇪");
  });

  it("puts the likeliest country first", ({ expect }) => {
    // "Afrique du Sud" holds "fr" too, and comes before in the alphabet.
    expect(codes("fr", "fr")[0]).toBe("FR");
    expect(codes("en", "+1")[0]).toBe("US");
    expect(codes("en", "44")[0]).toBe("GB");
    expect(codes("fr", "algerie")).toEqual(["DZ"]);
    expect(codes("en", "nowhere")).toEqual([]);
  });

  it("opens on the country asked for, else a known one", ({ expect }) => {
    expect(phoneCountry("be")).toBe("BE");
    expect(phoneCountry("nope")).toMatch(/^[A-Z]{2}$/);
  });
});
