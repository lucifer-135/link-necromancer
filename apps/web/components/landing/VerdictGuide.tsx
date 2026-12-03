/**
 * "What happened to the page": the four dead-link verdicts, each with its
 * glyph large in its own colour and one plain sentence a visitor understands
 * without knowing a status code.
 */

import type { Verdict } from "@link-necromancer/core/pure";
import { VERDICT_WORDS, VerdictIcon } from "../icons/VerdictIcon";

const VERDICTS: readonly { verdict: Verdict; word: string; colour: string; sentence: string }[] = [
  { verdict: "vampire", word: VERDICT_WORDS.vampire, colour: "text-vampire", sentence: "Somebody else controls this address now, or could buy it today." },
  { verdict: "ghost", word: VERDICT_WORDS.ghost, colour: "text-ghost", sentence: "The page is gone." },
  { verdict: "zombie", word: VERDICT_WORDS.zombie, colour: "text-zombie", sentence: "The address still answers, but the page you linked is not there." },
  { verdict: "wanderer", word: VERDICT_WORDS.wanderer, colour: "text-wanderer", sentence: "The page moved to a new address." },
];
export function VerdictGuide() {
  return (
    <section aria-labelledby="verdicts-heading" className="plate -mx-4 flex flex-col gap-6 px-4 py-6">
      <h2 id="verdicts-heading" className="font-display text-px48 text-ink">
        What happened to the page
      </h2>
      <ul className="flex flex-col">
        {VERDICTS.map((v) => (
          <li
            key={v.verdict}
            className="grid grid-cols-[3rem_1fr] items-start gap-x-4 gap-y-1 border-t border-rule py-5 md:grid-cols-[3.5rem_10rem_1fr] md:items-center md:gap-x-6"
          >
            <VerdictIcon verdict={v.verdict} size={48} className={`row-span-2 md:row-span-1 ${v.colour}`} />
            <span className={`font-display text-px24 ${v.colour}`}>{v.word}</span>
            <p className="max-w-quote text-base text-ink">{v.sentence}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
