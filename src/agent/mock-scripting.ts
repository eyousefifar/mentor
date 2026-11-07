import { type MockChatRequest, type MockScript } from "../providers/mock";
import { JUDGE_PROMPT_VERSION } from "../prompts/judge";
import { REWRITE_PROMPT_VERSION } from "../prompts/rewrite";
import { SYNTHESIZE_PROMPT_VERSION } from "../prompts/synthesize";
import { MEMORY_EXTRACT_PROMPT_VERSION } from "../prompts/memory-extract";
import { MEMORY_DECIDE_PROMPT_VERSION } from "../prompts/memory-decide";
import { REFLECT_PROMPT_VERSION } from "../prompts/reflect";
import { lexicalSimilarity } from "../memory/similarity";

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
      text: match[7]
        .replace(/\.\.\.$/, "")
        .replace(/\s+/g, " ")
        .trim(),
    });
  }
  return candidates;
}

/** Deterministic significant words of free text (order preserved). */
function significantWords(text: string, max: number): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const stopwords = new Set([
    "a",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "been",
    "but",
    "by",
    "can",
    "did",
    "do",
    "does",
    "for",
    "from",
    "had",
    "has",
    "have",
    "how",
    "i",
    "if",
    "in",
    "into",
    "is",
    "it",
    "its",
    "me",
    "my",
    "of",
    "on",
    "or",
    "our",
    "she",
    "should",
    "so",
    "that",
    "the",
    "their",
    "them",
    "then",
    "there",
    "these",
    "they",
    "this",
    "to",
    "was",
    "we",
    "were",
    "what",
    "when",
    "where",
    "which",
    "who",
    "why",
    "will",
    "with",
    "would",
    "you",
    "your",
    "am",
    "about",
    "after",
    "all",
    "also",
    "any",
    "because",
    "being",
    "he",
    "her",
    "here",
    "him",
    "his",
    "just",
    "more",
    "most",
    "no",
    "not",
    "now",
    "only",
    "other",
    "out",
    "over",
    "own",
    "same",
    "such",
    "than",
    "too",
    "very",
    "up",
    "down",
    "again",
    "get",
    "got",
    "one",
    "two",
    "really",
    "us",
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
      const subqueries = [
        ...new Set([q1, q2, q3].map((q) => q.trim()).filter((q) => q.length > 0)),
      ].slice(0, 3);
      const conflict = /manager|team|colleague|partner|friend|family|boss/.test(userMessage)
        ? "workplace_or_relationship_conflict"
        : null;
      const emotional = /angry|frustrat|anxi|worri|afraid|tense|overwhelm|panic|sad/.test(
        userMessage,
      )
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
        req.prompt.match(
          /^RESEARCH COVERAGE \(set by the retrieval loop; respect it\): (\w+)$/m,
        )?.[1] ?? "outside";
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
        perspectives[0].quotes.push({
          text: MOCK_FAKE_QUOTE,
          source_id: null,
          page: null,
          line: null,
        });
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
              tradeoffs:
                "Slower to act, but the ground confirms the plan before you commit standing to it.",
            }))
          : [];

      const situationWords = significantWords(situation, 12).join(" ");

      return JSON.stringify({
        protocol_state:
          sessionMode === "assess" ? "assess" : sessionMode === "review" ? "decide" : "options",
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

/**
 * prompt@memory-extract:v1 script: derive durable-fact bullets
 * deterministically from the USER lines of the conversation tail. The
 * bullets exercise the classifier: relationship (manager), coping
 * (avoid), preference (hedged ones carry low confidence and land
 * flagged), event fallback.
 */
function memoryExtractScript(): MockScript {
  return {
    match: (req: MockChatRequest) => req.prompt.includes("CONVERSATION TAIL:"),
    text: (req: MockChatRequest) => {
      const userLines = [...req.prompt.matchAll(/^USER: (.+)$/gm)].map((match) => match[1]);
      const bullets: string[] = [];
      for (const line of userLines) {
        const manager = line.match(/my manager is (?:now\s+)?([A-Za-z][a-zA-Z'-]*)/i);
        if (manager) bullets.push(`- User's manager is ${manager[1]}.`);
        const prefer = line.match(/\bI (might|may|maybe)?\s*(?:prefer|like)\s+(.+?)(?:[.!?]|$)/i);
        if (prefer) {
          const hedged = Boolean(prefer[1]);
          const object = prefer[2].trim().replace(/\s+/g, " ");
          bullets.push(
            hedged ? `- User might prefer ${object} (conf 0.45).` : `- User prefers ${object}.`,
          );
        }
        const avoid = line.match(/\bI avoid\s+(.+?)(?:[.!?]|$)/i);
        if (avoid) {
          bullets.push(`- User avoids ${avoid[1].trim().replace(/\s+/g, " ")}.`);
        }
        if (!manager && !prefer && !avoid) {
          const words = significantWords(line, 8).join(" ");
          if (words.length > 0) bullets.push(`- User is dealing with ${words}.`);
        }
        if (bullets.length >= 4) break;
      }
      return bullets.length > 0 ? bullets.join("\n") : "- No durable facts to retain.";
    },
  };
}

interface MockDecideCandidate {
  index: number;
  subject: string;
  content: string;
}

interface MockDecideExisting {
  id: string;
  content: string;
  status: string;
}

/**
 * prompt@memory-decide:v1 script: deterministic ops from lexical
 * similarity. Same-subject overlap >= 0.25 with different wording is a
 * permanent replacement (SUPERSEDE); >= 0.75 is a duplicate (SKIP);
 * everything else is new (ADD). DELETE never fires from the script
 * (retractions are handled in code).
 */
function memoryDecideScript(): MockScript {
  return {
    match: (req: MockChatRequest) => req.prompt.includes("EXISTING SIMILAR"),
    text: (req: MockChatRequest) => {
      const candidates: MockDecideCandidate[] = [
        ...req.prompt.matchAll(/^(\d+)\. subject=([^|]+) \| type=\S+ \| content=(.*?) \| conf=/gm),
      ].map((match) => ({
        index: Number(match[1]),
        subject: match[2].trim(),
        content: match[3].trim(),
      }));
      const existing: MockDecideExisting[] = [
        ...req.prompt.matchAll(/^(f_[A-Za-z0-9_-]+) \| (.*?) \| [^|]+->[^|]+ \| (\w+)$/gm),
      ].map((match) => ({ id: match[1], content: match[2].trim(), status: match[3] }));

      const lines: string[] = [];
      for (const candidate of candidates) {
        let bestOverall: { entry: MockDecideExisting; similarity: number } | null = null;
        let bestActive: { entry: MockDecideExisting; similarity: number } | null = null;
        for (const entry of existing) {
          const similarity = lexicalSimilarity(candidate.content, entry.content);
          if (bestOverall === null || similarity > bestOverall.similarity) {
            bestOverall = { entry, similarity };
          }
          if (
            entry.status === "active" &&
            (bestActive === null || similarity > bestActive.similarity)
          ) {
            bestActive = { entry, similarity };
          }
        }
        if (bestOverall && bestOverall.similarity >= 0.75) {
          lines.push(
            `Fact ${candidate.index}: SKIP - duplicate of ${bestOverall.entry.id} (similarity ${bestOverall.similarity.toFixed(2)})`,
          );
        } else if (bestActive && bestActive.similarity >= 0.25) {
          lines.push(
            `Fact ${candidate.index}: SUPERSEDE ${bestActive.entry.id} - updated information, same subject (similarity ${bestActive.similarity.toFixed(2)})`,
          );
        } else {
          lines.push(`Fact ${candidate.index}: ADD - new durable fact`);
        }
      }
      return lines.length > 0 ? lines.join("\n") : "";
    },
  };
}

/**
 * prompt@reflect:v1 script: parse the NEW FACTS block, cluster by subject,
 * promote a theme when a subject recurs, emit a digest from the contents.
 * Decay stays empty: the deterministic TTL sweep in code owns archiving.
 */
function reflectScript(): MockScript {
  return {
    match: (req: MockChatRequest) => req.prompt.includes("NEW FACTS"),
    object: (req: MockChatRequest) => {
      const factsBlock = req.prompt.split("NEW FACTS:")[1]?.split("THEMES:")[0] ?? "";
      const facts = [
        ...factsBlock.matchAll(
          /^(f_[A-Za-z0-9_-]+) \| ([^|]+) \| ([^|]+) \| ([^|]*) \| ([^|]*) \| conf/gm,
        ),
      ].map((match) => ({
        id: match[1].trim(),
        subject: match[3].trim(),
        content: match[5].trim(),
      }));

      const bySubject = new Map<string, string[]>();
      for (const fact of facts) {
        const list = bySubject.get(fact.subject) ?? [];
        list.push(fact.id);
        bySubject.set(fact.subject, list);
      }
      const patterns = [...bySubject.entries()]
        .filter(([, members]) => members.length >= 2)
        .map(([subject, members]) => ({
          name: `Recurring ${subject} matters`,
          description: `The user keeps returning to ${subject}; pattern seen across ${members.length} memories.`,
          memberFactIds: members,
        }));
      const promote = patterns.slice(0, 2).map((pattern) => ({
        name: pattern.name,
        bullet: `You tend to revisit ${pattern.name.replace(/^Recurring | matters$/g, "")} - surface it early in advice.`,
        memberFactIds: pattern.memberFactIds,
      }));
      const digest = facts.slice(0, 6).map((fact) => `- Noted: ${fact.content}`);
      if (digest.length === 0) digest.push("- No new memories this period.");
      return {
        digest,
        patterns,
        consolidation: { merges: [], contradictions: [], promote },
        decay: { archiveFactIds: [] },
      };
    },
  };
}

/** The rewrite prompt version tag appears in the system/prompt text. */
export function defaultMockScripts(): MockScript[] {
  const scripts = [
    rewriteScript(),
    judgeScript(),
    synthesizeScript(),
    memoryExtractScript(),
    memoryDecideScript(),
    reflectScript(),
  ];
  // Keep the version imports referenced so the prompt markers stay in sync
  // with the scripts' match functions (same templates).
  void JUDGE_PROMPT_VERSION;
  void REWRITE_PROMPT_VERSION;
  void SYNTHESIZE_PROMPT_VERSION;
  void MEMORY_EXTRACT_PROMPT_VERSION;
  void MEMORY_DECIDE_PROMPT_VERSION;
  void REFLECT_PROMPT_VERSION;
  return scripts;
}
