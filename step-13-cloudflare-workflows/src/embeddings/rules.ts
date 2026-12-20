/**
 * Splits a policy document into passages: ONE PASSAGE PER NUMBERED RULE.
 *
 * A rule is the unit an answer cites ("returns, line 5"), so each one is
 * embedded on its own. Bigger chunks would mix a discount rule with a returns
 * rule in one vector and blur both; smaller ones would cut a rule in half.
 *
 * The format (policies/<company>/<document>.md):
 *
 *   # Discounts                      <- the title (first "# " line)
 *
 *   1. Our list prices apply to ...  <- a rule: a number, a dot, the text,
 *   2. ...                              all on ONE line
 *
 * `line` is the rule's 1-based line number in the file, so a citation can be
 * checked against the file itself. Anything else that isn't blank or a heading
 * is refused, so no text is ever dropped without anyone noticing.
 */

export const MAX_PASSAGE_LENGTH = 1000;

export interface Passage {
  line: number;
  content: string;
}

export interface PolicyDocument {
  title: string;
  passages: Passage[];
}

const RULE = /^\d+\.\s+\S/;

export function splitRules(text: string): Passage[] {
  return parsePolicy(text).passages;
}

/** With `title` (the add_policy_document tool), the text needs no "# Title" line. */
export function parsePolicy(text: string, givenTitle?: string): PolicyDocument {
  let title = givenTitle?.trim() ?? "";
  const passages: Passage[] = [];
  text.replace(/\r\n/g, "\n").split("\n").forEach((raw, i) => {
    const line = raw.trim();
    const n = i + 1;
    if (line === "") return;
    if (line.startsWith("#")) {
      if (!title) title = line.replace(/^#+\s*/, "");
      return;
    }
    if (!RULE.test(line)) {
      throw new Error(`Line ${n} is not a numbered rule ("1. ..."), a heading or blank: "${line.slice(0, 60)}"`);
    }
    if (line.length > MAX_PASSAGE_LENGTH) {
      throw new Error(`Line ${n} is ${line.length} characters; a rule may have at most ${MAX_PASSAGE_LENGTH}. Split it into two rules.`);
    }
    passages.push({ line: n, content: line });
  });
  if (!title) throw new Error('The document has no title: start it with a "# Title" line.');
  if (passages.length === 0) throw new Error("The document has no numbered rules.");
  return { title, passages };
}
