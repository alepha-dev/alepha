import { useI18n } from "alepha/react/i18n";
import type { CountryCode } from "libphonenumber-js/min";
import { type RefObject, useMemo, useRef, useState } from "react";

import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from "../core/Combobox.tsx";
import type { PhoneCountry } from "./phoneNumbers.ts";
import type { PhoneNumbers } from "./usePhoneNumbers.ts";

export interface ControlPhoneCountryProps {
  phones: PhoneNumbers;
  country: CountryCode;
  disabled?: boolean;
  onPick: (country: CountryCode) => void;
  /**
   * The number input, which takes the focus once a country is picked.
   */
  numberRef: RefObject<HTMLInputElement | null>;
}

/**
 * The country of a phone field: its flag and calling code, opening the
 * searchable list of every country.
 */
export const ControlPhoneCountry = (props: ControlPhoneCountryProps) => {
  const { tr, lang } = useI18n();
  const { phones, country } = props;
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const picked = useRef(false);

  // Naming and sorting every country is for a list somebody opened.
  const countries = useMemo(
    () => (opened ? phones.phoneCountries(lang) : []),
    [opened, phones, lang],
  );
  const shown = useMemo(
    () => phones.searchCountries(countries, query),
    [phones, countries, query],
  );
  const current = countries.find((entry) => entry.code === country) ?? null;
  const dial = phones.dialOf(country);
  const name = phones.countryName(country, lang);

  return (
    <Combobox
      items={shown}
      value={current}
      disabled={props.disabled}
      filter={null}
      autoHighlight
      itemToStringLabel={(entry: PhoneCountry) => entry.name}
      isItemEqualToValue={(a: PhoneCountry, b: PhoneCountry) =>
        a.code === b.code
      }
      onOpenChange={(open) => {
        if (!open) return;
        picked.current = false;
        setOpened(true);
      }}
      onInputValueChange={setQuery}
      onValueChange={(entry: PhoneCountry | null) => {
        if (!entry) return;
        picked.current = true;
        setQuery("");
        props.onPick(entry.code);
      }}
    >
      <ComboboxTrigger
        disabled={props.disabled}
        aria-label={tr("controlPhone.country", {
          default: `Country: ${name} (${dial})`,
          args: [name, dial],
        })}
        data-slot="control-phone-country"
        className="text-foreground hover:bg-hover-weak focus-visible:ring-ring/50 flex h-6 min-w-20 items-center justify-between gap-1 rounded-md px-1.5 text-sm tabular-nums outline-none focus-visible:ring-3 [&>svg]:size-3.5"
      >
        <span aria-hidden>{phones.flagOf(country)}</span>
        <span dir="ltr">{dial}</span>
      </ComboboxTrigger>
      <ComboboxContent
        className="w-72 min-w-0"
        finalFocus={() => (picked.current ? props.numberRef.current : true)}
      >
        <ComboboxInput
          showTrigger={false}
          aria-label={tr("controlPhone.search", {
            default: "Search for a country",
          })}
          placeholder={tr("controlPhone.search", {
            default: "Search for a country",
          })}
        />
        <ComboboxEmpty>
          {tr("controlPhone.noCountry", { default: "No country found." })}
        </ComboboxEmpty>
        <ComboboxList
          aria-label={tr("controlPhone.countries", { default: "Countries" })}
        >
          {(entry: PhoneCountry) => (
            <ComboboxItem key={entry.code} value={entry}>
              <span aria-hidden>{entry.flag}</span>
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
              <span dir="ltr" className="text-muted-foreground tabular-nums">
                {entry.dial}
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
};
