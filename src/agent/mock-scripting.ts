import { type MockChatRequest, type MockScript } from "../providers/mock";
import { JUDGE_PROMPT_VERSION } from "../prompts/judge";
import { REWRITE_PROMPT_VERSION } from "../prompts/rewrite";
import { SYNTHESIZE_PROMPT_VERSION } from "../prompts/synthesize";

/**
 * Default scripted provider behavior for the running server under
 * MOCK_PROVIDERS=1 (docs/11 mock mode). The scripts are deterministic and
 * derive their answers from the prompt itself (RESEARCH blocks), so any
 * seeded corpus produces a realistic advisor flow: two real quotes that
 * verify, one deliberately fake quote the verifier must drop, grounded /
 * assess / outside branches. Unit tests may override with their own
 * setMockScripts calls; production never registers these (not mock mode).
 */

/** Deliberately not present in any fixture corpus; the verifier drops it. */
export const MOCK_FAKE_QUOTE = "The wings of strategy unfold only at dawn.";

const CANDIDATE_RE =
  /CANDIDATE (\S+) \| source (\S+) \| mentor ([^|\n]+) \| kind ([^|\n]+) \| ([^|\n]+) \| via ([^\n]*)\n(?:KNU \S+: [^\n]*\n)*TEXT<<<\n([\s\S]*?)\nTEXT/g;

interface MockCandidate {
  passageId: string;
  sourceId: string;
  mentor: string;
  kind: string;
  locator: string;
  text: string;
}

function parseCandidates(prompt: string): MockCandidate[] {
  const candidates: MockCandidate[] = [];
  CANDIDATE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CANDIDATE_RE.exec(prompt)) !== null) {
    candidates.push({
      passageId: match[1],
      sourceId: match[2],
      mentor: match[3].trim(),
      kind: match[4].trim(),
      locator: match[5].trim(),
      text: match[7].replace(/\.\.\.$/, "").replace(/\s+/g, " ").trim(),
    });
  }
  return candidates;
}

/** Deterministic significant words of free text (order preserved). */
function significantWords(text: string, max: number): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const stopwords = new Set([
    "a","an","and","are","as","at","be","been","but","by","can","did","do","does","for","from",
    "had","has","have","how","i","if","in","into","is","it","its","me","my","of","on","or","our",
    "she","should","so","that","the","their","them","then","there","these","they","this","to",
    "was","we","were","what","when","where","which","who","why","will","with","would","you",
    "your","am","about","after","all","also","any","because","being","he","her","here","him",
    "his","just","more","most","no","not","now","only","other","out","over","own","same","such",
    "than","too","very","up","down","again","get","got","one","two","really","us",
  ]);
  const filtered = words.filter((word) => word.length >= 2 && !stopwords.has(word));
  return [...new Set(filtered)].slice(0, max);
}

function firstSentences(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentences = flat.split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  let length = 0;
  for (const sentence of sentences) {
    if (length + sentence.length > maxChars) break;
    out.push(sentence);
    length += sentence.length;
    if (out.length >= 2) break;
  }
  return (out.length > 0 ? out.join(" ") : flat.slice(0, maxChars)).trim();
}

/** One exact substring of the passage snippet (verifier-safe by construction). */
function quoteSpan(snippet: string, sentenceCount: number): string {
  const flat = snippet.replace(/\s+/g, " ").trim();
  const sentences = flat.split(/(?<=[.!?])\s+/).filter((s) => s.length > 0);
  const span = sentences.slice(0, Math.max(1, sentenceCount)).join(" ");
  return (span.length >= 20 ? span : flat.slice(0, Math.min(80, flat.length))).trim();
}

interface MockPerspective {
  mentor: string;
  stance: string;
  confidence: number;
  quotes: { text: string; source_id: string | null; page: number | null; line: number | null }[];
  principles: string[];
  caveats: string[];
}

function rewriteScript(): MockScript {
  return {
    match: (req: MockChatRequest) =>
      req.prompt.includes("USER MESSAGE:") && req.prompt.includes("Rewrite for retrieval"),
    object: (req: MockChatRequest) => {
      const userMessage = req.prompt.match(/USER MESSAGE: (.*)/)?.[1] ?? req.prompt;
      const words = significantWords(userMessage, 10);
      const q1 = words.join(" ");
      const q2 = `${words.slice(0, 5).join(" ")} principle practice`;
      const q3 = `${words.slice(5).join(" ")} approach`;
      const subqueries = [...new Set([q1, q2, q3].map((q) => q.trim()).filter((q) => q.length > 0))].slice(0, 3);
      const conflict = /manager|team|colleague|partner|friend|family|boss/.test(userMessage)
        ? "workplace_or_relationship_conflict"
        : null;
      const emotional = /angry|frustrat|anxi|worri|afraid|tense|overwhelm|panic|sad/.test(userMessage)
        ? "elevated"
        : null;
      return {
        facets: {
          conflict_type: conflict,
          emotional_state: emotional,
          stakeholders: conflict ? "the user and the other party" : null,
          user_goal: null,
        },
        subqueries: subqueries.length >= 2 ? subqueries : [...subqueries, q1 || "the situation"],
        filters: { mentor: null, kind: null },
      };
    },
  };
}

function judgeScript(): MockScript {
  return {
    match: (req: MockChatRequest) => req.prompt.includes("QUESTION FACETS:"),
    object: (req: MockChatRequest) => {
      const candidates = [...req.prompt.matchAll(/CANDIDATE \S+ \| source/g)].length;
      const sufficient = candidates > 0;
      return {
        sufficient,
        gaps: sufficient ? [] : ["the corpus does not mention this situation"],
        page_reads: [],
        reason: sufficient
          ? `found ${candidates} candidate passage(s) covering the facets`
          : "no candidate passage matches the situation",
      };
    },
  };
}

function synthesizeScript(): MockScript {
  return {
    match: (req: MockChatRequest) => req.prompt.includes("STATE MACHINE (follow strictly)"),
    text: (req: MockChatRequest) => {
      const mode = req.prompt.match(/^MODE: (\w+)$/m)?.[1] ?? "advice";
      const situation = req.prompt.match(/^SITUATION: (.+)$/m)?.[1] ?? "";
      const coverage =
        req.prompt.match(/^RESEARCH COVERAGE \(set by the retrieval loop; respect it\): (\w+)$/m)?.[1] ??
        "outside";
      const candidates = parseCandidates(req.prompt);

      if (candidates.length === 0 || coverage === "outside") {
        return JSON.stringify({
          protocol_state: "assess",
          emotional_read:
            "I hear the question, and the sources ingested so far say nothing about it.",
          situation_map: {},
          perspectives: [],
          disagreements: [],
          options: [],
          socratic_question:
            "Can you add context or another source that speaks to this, so I can ground the advice?",
          memory_writes: [],
          meta: { mode: "outside", confidence: 0.2 },
        });
      }

      const byMentor = new Map<string, MockCandidate[]>();
      for (const candidate of candidates) {
        const list = byMentor.get(candidate.mentor) ?? [];
        list.push(candidate);
        byMentor.set(candidate.mentor, list);
      }
      const mentorGroups = [...byMentor.entries()].slice(0, 3);
      const sessionMode = mode === "assess" ? "assess" : mode === "review" ? "review" : "advice";

      const perspectives: MockPerspective[] = mentorGroups.map(([mentor, group]) => {
        const top = group[0];
        const quote = quoteSpan(top.text, 1);
        return {
          mentor,
          stance: `${mentor} would measure the ground first: ${firstSentences(top.text, 160)}`,
          confidence: 0.7,
          quotes: [{ text: quote, source_id: top.sourceId, page: 1, line: 1 }],
          principles: [firstSentences(top.text, 80)],
          caveats: [
            `The corpus speaks of its own terrain; apply the principle, not the metaphor (${top.kind}).`,
          ],
        };
      });

      // The scripted fake quote rides on the first perspective; the exact
      // verifier must drop it (acceptance: fake quote -> no chip).
      if (perspectives.length > 0) {
        perspectives[0].quotes.push({ text: MOCK_FAKE_QUOTE, source_id: null, page: null, line: null });
      }

      const disagreements =
        mentorGroups.length >= 2
          ? [
              `${mentorGroups[0][0]} emphasizes "${firstSentences(quoteSpan(mentorGroups[0][1][0].text, 1), 60)}", while ${mentorGroups[1][0]} counters with "${firstSentences(quoteSpan(mentorGroups[1][1][0].text, 1), 60)}".`,
            ]
          : [];

      const options =
        sessionMode === "advice"
          ? mentorGroups.slice(0, 3).map(([mentor, group]) => ({
              label: `Test the revised plan on one small stake, per ${mentor}`,
              basis: [{ mentor, locator: group[0].locator }],
              tradeoffs: "Slower to act, but the ground confirms the plan before you commit standing to it.",
            }))
          : [];

      const situationWords = significantWords(situation, 12).join(" ");

      return JSON.stringify({
        protocol_state: sessionMode === "assess" ? "assess" : sessionMode === "review" ? "decide" : "options",
        emotional_read:
          sessionMode === "assess"
            ? "The stakes feel high right now, so the goal is to slow the moment down before any move."
            : "Moderate tension with a clear goal: a workable next step, not a verdict.",
        situation_map: Object.fromEntries(
          mentorGroups.map(([mentor]) => [
            mentor,
            `${mentor} reads this as a question of ground and timing; measure the terrain before committing.`,
          ]),
        ),
        perspectives,
        disagreements,
        options,
        socratic_question:
          sessionMode === "assess"
            ? "What would handled well look like to you a week from now?"
            : "Which part of the plan will you test on the smallest stake first?",
        memory_writes:
          sessionMode === "assess" || situationWords.length === 0
            ? []
            : [{ type: "event", content: situationWords }],
        meta: { mode: coverage === "outside" ? "outside" : coverage, confidence: 0.72 },
      });
    },
  };
}

/** The rewrite prompt version tag appears in the system/prompt text. */
export function defaultMockScripts(): MockScript[] {
  const scripts = [rewriteScript(), judgeScript(), synthesizeScript()];
  // Keep the version imports referenced so the prompt markers stay in sync
  // with the scripts' match functions (same templates).
  void JUDGE_PROMPT_VERSION;
  void REWRITE_PROMPT_VERSION;
  void SYNTHESIZE_PROMPT_VERSION;
  return scripts;
}
