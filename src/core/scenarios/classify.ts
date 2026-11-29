// Which problem category an autonomy problem belongs to (docs/guide/scenarios.md#categories):
// movement ("can't get from here to there"), safety ("not safe right now"), needs ("missing
// something it needs"), or other. The autonomy brief names it and the scenario gate runs that
// category's scenarios. Pure, keyword based; the coding agent confirms or corrects it.
import type { Category } from './types.ts'

export type ProblemCategory = Category | 'other'

const WORDS: Record<Category, RegExp[]> = {
  movement: [
    /\bno path\b/, /\bpath(?:find|ing)?\b/, /\bstuck\b/, /\bsame spot\b/, /\bunreachable\b/, /\bcan'?t (?:reach|get (?:to|down|out|up))\b/,
    /\bget(?:ting)? (?:down|out|up)\b/, /\btree ?top\b/, /\bperch\b/, /\bshaft\b/, /\bflooded\b/, /\bpit\b/, /\bice\b/, /\bfrozen\b/,
    /\bpowder ?snow\b/, /\bspawn protection\b/, /\bprotected\b/, /\bcan'?t break\b/, /\bsprint\b/, /\bledge\b/, /\bcliff\b/,
    /\bfell\b/, /\bfall(?:ing)?\b/, /\bclimb\b/, /\bgoto\b/, /\btravel\b/, /\bswim\b/, /\bwalk(?:ing)?\b/, /\bmoved? (?:only|less)\b/
  ],
  safety: [
    /\bslain\b/, /\bkilled by\b/, /\bshot\b/, /\bblown up\b/, /\bexplo(?:ded|sion)\b/, /\bcreeper\b/, /\bskeleton\b/, /\bzombie\b/,
    /\bspider\b/, /\bdrown(?:ed|ing)?\b/, /\bhusk\b/, /\bwitch\b/, /\bphantom\b/, /\bmobs?\b/, /\bhostiles?\b/, /\bnight\b/,
    /\blow (?:hp|health)\b/, /\bhealth\b/, /\bdeaths?\b/, /\bdied\b/, /\bdeath loop\b/, /\bfight\b/, /\bshield\b/, /\barmou?r\b/
  ],
  needs: [
    /\bno (?:wood|logs?|tools?|pickaxe|axe|sword|weapon|food|bed|planks|sticks|stone|seeds|iron)\b/, /\bmissing\b/, /\bneeds?\b/,
    /\bwood\b/, /\blogs?\b/, /\bpickaxe\b/, /\btools?\b/, /\bweapon\b/, /\bfood\b/, /\bhungry\b/, /\bstarv/, /\bbed\b/,
    /\bcraft/, /\bsticks\b/, /\bwait(?:s|ing)? (?:for|forever)\b/, /\bdeadlock\b/, /\bgate\b/, /\bblocker\b/, /\bidle\b/, /\bgather/
  ]
}

/** Words that settle it more than the rest (a blocker "no planks" is a need even when the status says stuck). */
const STRONG: Record<Category, RegExp[]> = {
  movement: [/\bno path\b/, /\bcan'?t get (?:down|out|up)\b/],
  safety: [/\b(?:slain|shot|blown up|killed) by\b/, /\bdeath loop\b/],
  needs: [/\bno (?:wood|logs?|tools?|pickaxe|axe|sword|weapon|food|bed|planks|sticks|stone|iron)\b/, /\bwait(?:s|ing)? forever\b/, /\bdeadlock\b/]
}

/** Kind priors: what the detector saw before any words. */
const PRIOR: Record<string, Partial<Record<Category, number>>> = {
  stuck: { movement: 3 },
  same_spot: { movement: 2, needs: 1 },
  death_loop: { safety: 3 },
  deaths: { safety: 3 },
  idle_blocked: { needs: 3 },
  failures: {},
  regression: {},
  crash: {},
  manual: {}
}

export interface Classification {
  category: ProblemCategory
  /** Score per category, highest first; empty when nothing matched. */
  scores: { category: Category, score: number }[]
}

/** The category of a problem from its kind, title and evidence. */
export function classifyProblem (p: { kind: string, title: string, evidence?: readonly string[] }): Classification {
  const text = `${p.title}\n${(p.evidence ?? []).join('\n')}`.toLowerCase()
  const scores: { category: Category, score: number }[] = []
  for (const c of Object.keys(WORDS) as Category[]) {
    let score = PRIOR[p.kind]?.[c] ?? 0
    for (const re of WORDS[c]) if (re.test(text)) score++
    // the title says more than the evidence
    for (const re of WORDS[c]) if (re.test(p.title.toLowerCase())) score++
    for (const re of STRONG[c]) if (re.test(text)) score += 4
    if (score > 0) scores.push({ category: c, score })
  }
  scores.sort((a, b) => b.score - a.score)
  const top = scores[0]
  if (!top || p.kind === 'crash') return { category: 'other', scores }
  return { category: top.category, scores }
}
