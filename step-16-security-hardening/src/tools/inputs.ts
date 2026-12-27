import { z } from "zod";
import { hasHidden, UNTRUSTED } from "../untrusted";

/**
 * Input rules that several tools share. Every tool also uses z.strictObject:
 * an argument it doesn't know is refused, not silently ignored, so a model
 * that sends, say, org_id learns that it does nothing.
 */

/**
 * One line of ordinary text: no line breaks, control or invisible characters.
 * A refine, not a pattern: a pattern would go into the tool's JSON Schema,
 * where \p{...} is not portable (see src/company/playbook.ts).
 */
export const lineOf = (what: string, min: number, max: number) =>
  z
    .string({ error: `${what} must be text.` })
    .trim()
    .min(min, { error: min === 1 ? `${what} can't be empty.` : `${what} must be at least ${min} characters.` })
    .max(max, { error: `${what} can be at most ${max} characters.` })
    .refine((text) => !hasHidden(text), { error: `${what} must be one line of plain text, with no line breaks or invisible characters.` });

/** The output field that says a result has text from outside. Its value is always UNTRUSTED. */
export const UntrustedNote = z.literal(UNTRUSTED).describe("How to treat the names and other text in this result.");

const FIRST_DAY = "2000-01-01";
const LAST_DAY = "2100-12-31";

/** A date to filter orders by. The range is the one a report's year has. */
export const orderDay = (what: string) =>
  z.iso
    .date({ error: `${what} must be a date written YYYY-MM-DD, such as 2025-03-01.` })
    .refine((day) => day >= FIRST_DAY && day <= LAST_DAY, { error: `${what} must be from ${FIRST_DAY} to ${LAST_DAY}.` })
    .optional()
    .describe(`Optional. ${what}, YYYY-MM-DD, inclusive. Leave out for no limit.`);
