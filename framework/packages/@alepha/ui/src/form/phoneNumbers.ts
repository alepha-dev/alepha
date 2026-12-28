import {
  AsYouType,
  type CountryCode,
  getCountries,
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
} from "libphonenumber-js/min";
import metadata from "libphonenumber-js/min/metadata";

/**
 * What `ControlPhone` knows about phone numbers.
 *
 * ⚠️ Import its TYPES only: this file carries `libphonenumber-js` and its
 * country tables, about 35 KB gzipped, and is loaded by `usePhoneNumbers`
 * once a phone field is on the page. A value import anywhere in the kit puts
 * all of it in every form.
 */

/**
 * What the field shows, and what it hands the form.
 */
export interface PhoneTyping {
  /**
   * The country the picker shows.
   */
  country: CountryCode;
  /**
   * The number without its country's code, laid out (`6 12 34 56 78`).
   */
  national: string;
  /**
   * The form's value: E.164, or `+` and the digits so far while the number
   * is incomplete. `""` when blank.
   */
  value: string;
}

/**
 * What an edit leaves: the reading, and where the caret goes.
 */
export interface PhoneEdit {
  typing: PhoneTyping;
  /**
   * How many digits of the national part sit before the caret.
   */
  caretDigits: number;
}

/**
 * One row of the country list.
 */
export interface PhoneCountry {
  code: CountryCode;
  /**
   * The calling code, `+33`.
   */
  dial: string;
  /**
   * The flag emoji.
   */
  flag: string;
  /**
   * The country's name, in the reader's language.
   */
  name: string;
  /**
   * The main country of a calling code several share (`US` for `+1`).
   */
  main: boolean;
}

/**
 * The country a number typed without its code belongs to: the one asked for,
 * else the browser's region, else `US`.
 */
export const phoneCountry = (code?: string | null): CountryCode => {
  const asked = code?.trim().toUpperCase();
  if (asked && isSupportedCountry(asked)) return asked;
  const region = browserRegion();
  return region && isSupportedCountry(region) ? region : "US";
};

/**
 * `+33` for `FR`.
 */
export const dialOf = (country: CountryCode): string =>
  `+${getCountryCallingCode(country)}`;

/**
 * The flag emoji of a country: its two letters as regional indicators.
 */
export const flagOf = (country: string): string =>
  String.fromCodePoint(
    ...Array.from(
      country.toUpperCase(),
      (letter) => 0x1f1e6 + letter.charCodeAt(0) - 65,
    ),
  );

/**
 * What the field shows once `text` is typed in it under `country`.
 *
 * A number with its code (`+32 470...`, `0032 470...`) switches the country.
 * A trunk `0` is dropped where the country drops it (`07` reads `7` in
 * France) and kept where it is part of the number (Italy).
 */
export const typePhone = (text: string, country: CountryCode): PhoneTyping => {
  const trimmed = text.trim();
  const digits = digitsOf(trimmed);
  if (trimmed.startsWith("+") || digits.startsWith("00")) {
    const after = trimmed.startsWith("+") ? digits : digits.slice(2);
    const typing = new AsYouType();
    typing.input(`+${after}`);
    const code = typing.getCallingCode();
    // `+3` names no country yet: the text stays as typed.
    if (!code) return { country, national: trimmed, value: `+${after}` };
    const next = countryForCode(code, country);
    const national = typing.getNumber()?.nationalNumber ?? "";
    return {
      country: next,
      national: layout(next, national),
      value: national ? `+${code}${national}` : "",
    };
  }
  if (!digits) return { country, national: "", value: "" };
  const typing = new AsYouType(country);
  typing.input(digits);
  const national = typing.getNumber()?.nationalNumber ?? "";
  // A lone trunk `0` stays on screen until the next digit replaces it.
  if (!national) return { country, national: digits, value: "" };
  return {
    country,
    national: layout(country, national),
    value: `${dialOf(country)}${national}`,
  };
};

/**
 * A stored value as the field opens it. One stored without its code
 * (`06 12 34 56 78`) is read in `country`; one nobody can read is shown as it
 * is, to be typed again.
 */
export const splitPhone = (text: string, country: CountryCode): PhoneTyping => {
  const stored = text.trim();
  if (!stored) return { country, national: "", value: "" };
  const phone = parsePhoneNumberFromString(stored, country);
  if (!phone) {
    // Too short to be read as a number, but its country can be.
    return stored.startsWith("+")
      ? typePhone(stored, country)
      : { country, national: stored, value: stored };
  }
  const own = countryForCode(phone.countryCallingCode, country);
  return {
    country: own,
    national: layout(own, phone.nationalNumber),
    value: phone.number,
  };
};

/**
 * An edit of the field: `shown` was on screen, `text` is there now with the
 * caret at `cursor`.
 *
 * A number pasted with its code after digits already there replaces them.
 * Deleting a space alone takes the digit beside it (before it on Backspace,
 * after it on Delete), or the layout would put the space straight back.
 */
export const editPhone = (
  shown: string,
  text: string,
  cursor: number,
  forward: boolean,
  country: CountryCode,
): PhoneEdit => {
  let edited = text;
  let caret = cursor;
  const plus = edited.indexOf("+");
  if (plus > 0) {
    edited = edited.slice(plus);
    caret = Math.max(0, caret - plus);
  }
  let before = digitsOf(edited.slice(0, caret)).length;
  if (
    edited.length < shown.length &&
    digitsOf(edited) === digitsOf(shown) &&
    !shown.startsWith("+")
  ) {
    const digits = digitsOf(edited);
    const at = forward ? before : before - 1;
    if (at >= 0 && at < digits.length) {
      edited = digits.slice(0, at) + digits.slice(at + 1);
      if (!forward) before -= 1;
    }
  }
  const typing = typePhone(edited, country);
  // The digits the reading dropped (a trunk `0`, a country's code) were at
  // the front.
  const dropped = Math.max(
    0,
    digitsOf(edited).length - digitsOf(typing.national).length,
  );
  return { typing, caretDigits: Math.max(0, before - dropped) };
};

/**
 * The caret's index in `display` after its first `digits` digits.
 */
export const caretIndex = (display: string, digits: number): number => {
  if (digits <= 0) return display.startsWith("+") ? 1 : 0;
  let seen = 0;
  for (let i = 0; i < display.length; i++) {
    if (/\d/.test(display[i] ?? "")) seen += 1;
    if (seen === digits) return i + 1;
  }
  return display.length;
};

/**
 * Whether a number has a length its country uses. Read in `country` when it
 * carries no code. A blank is not a wrong number.
 */
export const isPhonePossible = (
  value: string,
  country: CountryCode,
): boolean => {
  const text = value.trim();
  if (!text) return true;
  return parsePhoneNumberFromString(text, country)?.isPossible() ?? false;
};

/**
 * A country's name in the reader's language, its code when there is none.
 */
export const countryName = (country: CountryCode, lang: string): string =>
  regionNames(lang)?.of(country) ?? country;

/**
 * Every country, by name in the reader's language.
 */
export const phoneCountries = (lang: string): PhoneCountry[] => {
  const names = regionNames(lang);
  return getCountries()
    .map((code) => ({
      code,
      dial: dialOf(code),
      flag: flagOf(code),
      name: names?.of(code) ?? code,
      main: mainCountry(getCountryCallingCode(code)) === code,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, lang));
};

/**
 * The countries a search keeps, by name, ISO code or calling code, the most
 * likely first: `fr` is France before South Africa's French name, and `+1`
 * the United States before the islands sharing it.
 */
export const searchCountries = (
  countries: PhoneCountry[],
  query: string,
): PhoneCountry[] => {
  const q = fold(query.trim());
  if (!q) return countries;
  const digits = q.replace(/^\+/, "");
  const byDial = /^\d+$/.test(digits);
  const rank = (country: PhoneCountry): number => {
    if (byDial) {
      const dial = country.dial.slice(1);
      if (dial === digits) return country.main ? 0 : 1;
      return dial.startsWith(digits) ? 2 : -1;
    }
    if (country.code.toLowerCase() === q) return 0;
    const name = fold(country.name);
    if (name.startsWith(q)) return 1;
    return name.includes(q) ? 2 : -1;
  };
  return countries
    .map((country) => ({ country, rank: rank(country) }))
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.country);
};

const digitsOf = (text: string): string => text.replace(/\D/g, "");

const fold = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * The region of the browser's first language, guessed from the language when
 * it names none (`fr` is `FR`).
 */
const browserRegion = (): string | undefined => {
  try {
    return new Intl.Locale(navigator.language).maximize().region;
  } catch {
    return undefined;
  }
};

const regionNames = (lang: string): Intl.DisplayNames | undefined => {
  try {
    return new Intl.DisplayNames([lang, "en"], { type: "region" });
  } catch {
    return undefined;
  }
};

const mainCountry = (code: string): string | undefined =>
  (metadata as { country_calling_codes: Record<string, string[]> })
    .country_calling_codes[code]?.[0];

/**
 * The country a calling code is read in: the current one when it shares the
 * code (a Canadian `+1` stays Canadian), else the code's main country.
 */
const countryForCode = (code: string, current: CountryCode): CountryCode => {
  if (getCountryCallingCode(current) === code) return current;
  const main = mainCountry(code);
  return main && isSupportedCountry(main) ? main : current;
};

/**
 * The number laid out the international way, without its country's code.
 */
const layout = (country: CountryCode, national: string): string => {
  if (!national) return "";
  const dial = dialOf(country);
  return new AsYouType(country)
    .input(`${dial}${national}`)
    .replace(dial, "")
    .trim();
};
