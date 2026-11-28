/** CSS pixels, not points. Used by the browser's rendered-text contrast audit. */
export function minimumTextContrast(fontSize: number, fontWeight: number): number {
  const large = fontSize >= 24 || (fontSize >= 14 * 96 / 72 && fontWeight >= 700);
  return large ? 3 : 4.5;
}
