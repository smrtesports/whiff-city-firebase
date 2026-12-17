import {
  countryCodes,
  usCodes,
  canadaCodes,
  ukCodes,
  australiaCodes,
} from "svelte-svg-flags";

const key = (value: unknown): string =>
  typeof value === "string" ? value.trim().toUpperCase() : "";

const displayNames = new Intl.DisplayNames(["en"], {
  type: "region",
});

export const countryOptions = countryCodes
  .map(({ alpha2, alpha3, name }) => ({
    code: key(alpha2),
    alpha3: key(alpha3),
    officialName: name,
  }))
  .filter(
    ({ code, alpha3 }) =>
      /^[A-Z]{2}$/.test(code) && /^[A-Z]{3}$/.test(alpha3) && code !== "AN",
  )
  .map((option) => {
    const name = displayNames.of(option.code) ?? option.officialName;

    return {
      ...option,
      name,
      label: `${name} (${option.code})`,
    };
  })
  .sort((a, b) => a.name.localeCompare(b.name));

const subdivisionMaps: Readonly<
  Partial<Record<string, Readonly<Record<string, string>>>>
> = {
  US: usCodes,
  CA: canadaCodes,
  GB: ukCodes,
  AU: australiaCodes,
};

export interface PlayerLocation {
  country: string;
  state: string;
}

export const normalizeCountry = (value: unknown): string => {
  const input = key(value);

  if (!input) return "";

  const code = countryOptions.find(
    (option) => option.code === input || option.alpha3 === input,
  );

  if (code) return code.code;

  const matches = countryOptions.filter((option) =>
    [option.name, option.officialName, option.label].some(
      (name) => key(name) === input,
    ),
  );

  return matches.length === 1 ? matches[0].code : "";
};

export const countryLabel = (country: unknown): string =>
  countryOptions.find((option) => option.code === normalizeCountry(country))
    ?.label ?? "";

export const getSubdivisionOptions = (value: unknown) => {
  const country = normalizeCountry(value);

  const subdivisions: Readonly<Record<string, string>> =
    subdivisionMaps[country] ?? {};

  return Object.entries(subdivisions)
    .map(([code, name]) => ({
      code: `${country}-${code.toUpperCase()}`,
      name,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
};

export const normalizeLocation = (
  countryInput: unknown,
  stateInput: unknown,
): PlayerLocation => {
  const country = normalizeCountry(countryInput);
  const stateKey = key(stateInput);

  const state =
    getSubdivisionOptions(country).find((option) =>
      [option.code, option.code.slice(3), option.name].some(
        (value) => key(value) === stateKey,
      ),
    )?.code ?? "";

  return { country, state };
};
