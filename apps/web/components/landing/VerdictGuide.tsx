/**
 * "What happened to the page": the four dead-link verdicts, each with its
 * glyph large in its own colour and the plain sentence from the product
 * description (.kiro/steering/product.md).
 */

import type { ReactNode } from "react";
import type { Verdict } from "@link-necromancer/core/pure";
import { VERDICT_WORDS, VerdictIcon } from "../icons/VerdictIcon";

const VERDICTS: readonly { verdict: Verdict; word: string; colour: string; sentence: ReactNode }[] = [
  {
    verdict: "vampire",
    word: VERDICT_WORDS.vampire,
    colour: "text-vampire",
    sentence: "The domain is buyable, changed owner after the link was added, is parked, or redirects to an unrelated or hostile site.",
  },
  { verdict: "ghost", word: VERDICT_WORDS.ghost, colour: "text-ghost", sentence: "The resource is gone (404, 410, DNS NXDOMAIN)." },
  {
    verdict: "zombie",
    word: VERDICT_WORDS.zombie,
    colour: "text-zombie",
    sentence: (
      <>
        The page answers 200 but is dead inside: a soft-404 page, a deep link that now lands on the home page, content that has drifted since
        the link was added, or a missing <code className="font-mono text-sm">#fragment</code>.
      </>
    ),
  },
  {
    verdict: "wanderer",
    word: VERDICT_WORDS.wanderer,
    colour: "text-wanderer",
    sentence: "A permanent redirect or an http-to-https upgrade on the same domain.",
  },
];

export function VerdictGuide() {
  return (
    <section aria-labelledby="verdicts-heading" className="flex flex-col gap-6">
      <h2 id="verdicts-heading" className="text-xl text-ink">
        What happened to the page
      </h2>
      <ul className="flex flex-col">
        {VERDICTS.map((v) => (
          <li
            key={v.verdict}
            className="grid grid-cols-[3rem_1fr] items-start gap-x-4 gap-y-1 border-t border-rule py-5 md:grid-cols-[3.5rem_10rem_1fr] md:items-center md:gap-x-6"
          >
            <VerdictIcon verdict={v.verdict} size={48} className={`row-span-2 md:row-span-1 ${v.colour}`} />
            <span className={`text-lg ${v.colour}`}>{v.word}</span>
            <p className="max-w-quote text-base text-ink">{v.sentence}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
