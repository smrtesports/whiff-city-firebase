export const readTextInput = (
  event: Event,
): string => {
  const target = event.currentTarget;

  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement
  ) {
    return target.value;
  }

  throw new Error(
    "Invalid text input.",
  );
};

export const readNumberInput = (
  event: Event,
): number | undefined => {
  const target = event.currentTarget;

  if (!(target instanceof HTMLInputElement)) {
    throw new Error(
      "Invalid numeric input.",
    );
  }

  const value = target.valueAsNumber;

  return Number.isFinite(value)
    ? value
    : undefined;
};

export const readCheckboxInput = (
  event: Event,
): boolean => {
  const target = event.currentTarget;

  if (!(target instanceof HTMLInputElement)) {
    throw new Error(
      "Invalid checkbox input.",
    );
  }

  return target.checked;
};