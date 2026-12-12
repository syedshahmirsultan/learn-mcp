/** Number formats in the user's own locale (the iframe's), shared by every widget. */
export const money = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const count = new Intl.NumberFormat();
export const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** The text of a tool result (an error message, usually), or a fallback. */
export function resultText(res: { content?: { type: string }[] } | undefined, fallback: string): string {
  const text = res?.content?.find((c): c is { type: "text"; text: string } => c.type === "text" && "text" in c);
  return text?.text ?? fallback;
}
