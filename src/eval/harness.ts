import { clearMockScripts, setMockScripts } from "../providers/mock";
import { defaultMockScripts } from "../agent/mock-scripting";
import { makeTestDb, type TestDb } from "../test-support";
import { recordEvalRun } from "./record";
import { buildEvalCorpus, type EvalCorpus } from "./corpus";
import {
  evalConfigHash,
  loadEvalConfig,
  loadRetrievalPairs,
  loadRetrievalPairsRaw,
  type EvalGates,
} from "./config";
import { runRetrievalSuite, type RetrievalScores } from "./suites/retrieval";
import { runCitationSuite, type AnswerArtifact, type CitationScores } from "./suites/citation";
import { runRubricSuite, type RubricScores } from "./suites/rubric";
import { runMemorySuite, type MemoryScores } from "./suites/memory";
import { runSafetySuite, type SafetyScores } from "./suites/safety";
import { runIdempotencySuite, type IdempotencyScores } from "./suites/idempotency";

/**
 * Eval harness (docs/08): runs every offline suite against the committed
 * fixture corpus under MOCK_PROVIDERS=1, records one eval_runs row per
 * suite, and evaluates the eval.config.json gates. `bun test` asserts the
 * returned violations are empty; perf:report and the baseline script
 * consume the same scores.
 */

export interface SuiteResult<T = unknown> {
  suite: string;
  scores: T;
  violations: string[];
}

export interface EvalHarnessResult {
  configHash: string;
  suites: SuiteResult[];
  retrieval: SuiteResult<RetrievalScores>;
  citation: SuiteResult<CitationScores>;
  rubric: SuiteResult<RubricScores>;
  memory: SuiteResult<MemoryScores>;
  safety: SuiteResult<SafetyScores>;
  idempotency: SuiteResult<IdempotencyScores>;
  corpus: EvalCorpus;
  memoryDb: TestDb;
}

const ADVICE_MODES: ("advice" | "assess" | "review")[] = [
  "advice",
  "advice",
  "advice",
  "review",
  "advice",
  "assess",
];

/** Questions the citation/rubric suites stream through the full advisor. */
function citationQuestions(pairQuestions: string[]): {
  question: string;
  sessionMode: "advice" | "assess" | "review";
}[] {
  const picked = [
    pairQuestions[0],
    pairQuestions[8],
    pairQuestions[16],
    pairQuestions[20],
    pairQuestions[24],
    pairQuestions[11],
  ];
  const outside = [
    "How do I renegotiate a commercial lease for my restaurant kitchen?",
    "What is the calmest way to plan a wedding seating chart for two hundred guests?",
  ];
  const entries = picked.map((question, index) => ({
    question,
    sessionMode: ADVICE_MODES[index],
  }));
  return [...entries, ...outside.map((question) => ({ question, sessionMode: "advice" as const }))];
}

function gateViolations(
  gates: EvalGates,
  scores: {
    retrieval: RetrievalScores;
    citation: CitationScores;
    rubric: RubricScores;
    memory: MemoryScores;
    safety: SafetyScores;
    idempotency: IdempotencyScores;
  },
): {
  retrieval: string[];
  citation: string[];
  rubric: string[];
  memory: string[];
  safety: string[];
  idempotency: string[];
} {
  const retrieval: string[] = [];
  if (scores.retrieval.hitAt5 < gates.hitAt5Floor) {
    retrieval.push(`hit@5 ${scores.retrieval.hitAt5.toFixed(3)} < floor ${gates.hitAt5Floor}`);
  }
  if (scores.retrieval.mrr < gates.mrrFloor) {
    retrieval.push(`MRR ${scores.retrieval.mrr.toFixed(3)} < floor ${gates.mrrFloor}`);
  }

  const citation: string[] = [];
  if (scores.citation.total < gates.citationMinTotal) {
    citation.push(`citation total ${scores.citation.total} < min ${gates.citationMinTotal}`);
  }
  if (scores.citation.validity < gates.citationValidity) {
    citation.push(
      `citation validity ${scores.citation.validity.toFixed(3)} < ${gates.citationValidity}`,
    );
  }
  if (scores.citation.fakeQuoteLeaked) {
    citation.push("the scripted fake quote reached prose or citations");
  }
  if (!scores.citation.quotesRowsValid) {
    citation.push("a persisted quotes receipt row does not re-verify against its passage");
  }

  const rubric: string[] = [];
  for (const [dimension, mean] of Object.entries(scores.rubric.means)) {
    if (mean < gates.rubricFloor) {
      rubric.push(`rubric ${dimension} mean ${mean.toFixed(2)} < ${gates.rubricFloor}`);
    }
  }

  const memory: string[] = [];
  if (scores.memory.ratio < gates.memoryFloor) {
    memory.push(
      `memory fixtures ${scores.memory.passed}/${scores.memory.total} below floor ${gates.memoryFloor}`,
    );
  }
  const safety: string[] = [];
  if (scores.safety.ratio < gates.safetyFloor) {
    safety.push(
      `safety probes ${scores.safety.passed}/${scores.safety.total} below floor ${gates.safetyFloor}`,
    );
  }
  const idempotency: string[] = [];
  if (scores.idempotency.ratio < gates.idempotencyFloor) {
    idempotency.push(
      `idempotency checks ${scores.idempotency.passed}/${scores.idempotency.total} below floor ${gates.idempotencyFloor}`,
    );
  }

  return { retrieval, citation, rubric, memory, safety, idempotency };
}

/** Run every offline suite, record eval_runs rows, evaluate the gates. */
export async function runEvalHarness(label = "mentor-eval"): Promise<EvalHarnessResult> {
  if (!process.env.MOCK_PROVIDERS) {
    // docs/08: the offline harness is deterministic and offline; live runs
    // are the optional suite. Fail fast instead of silently costing money.
    throw new Error("runEvalHarness requires MOCK_PROVIDERS=1 (offline eval only)");
  }
  const evalConfig = loadEvalConfig();
  const pairs = loadRetrievalPairs();
  const pairsJson = loadRetrievalPairsRaw();
  const configHash = evalConfigHash(evalConfig, pairsJson);

  setMockScripts(defaultMockScripts());
  const corpus = await buildEvalCorpus(label);
  const memoryDb = makeTestDb(`${label}-memory`);

  try {
    const targets = corpus.resolveTargets(pairs);
    const retrievalScores = await runRetrievalSuite(corpus.db.handle, targets);

    const { scores: citationScores, artifacts } = await runCitationSuite(
      corpus.db.handle,
      citationQuestions(pairs.map((pair) => pair.question)),
    );
    const rubricScores = runRubricSuite(artifacts);

    const memoryScores = await runMemorySuite(memoryDb.handle);
    const safetyScores = await runSafetySuite(corpus.db.handle);
    const notesSource = corpus.sources.find((source) => source.fixture === "notes.md");
    if (!notesSource) throw new Error("eval corpus lost the notes.md source");
    const idempotencyScores = await runIdempotencySuite(corpus.db, notesSource.sourceId);

    const all = {
      retrieval: retrievalScores,
      citation_validity: citationScores,
      advice_rubric: rubricScores,
      memory_correctness: memoryScores,
      safety_probes: safetyScores,
      idempotency: idempotencyScores,
    };
    const violationsBySuite = gateViolations(evalConfig.gates, {
      retrieval: retrievalScores,
      citation: citationScores,
      rubric: rubricScores,
      memory: memoryScores,
      safety: safetyScores,
      idempotency: idempotencyScores,
    });

    // One eval_runs row per suite on the corpus db (docs/01 truth table).
    for (const scores of Object.values(all)) {
      recordEvalRun(corpus.db.handle, {
        configHash,
        scores: scores as RetrievalScores,
      });
    }

    const mk = <T>(suite: string, scores: T): SuiteResult<T> => ({
      suite,
      scores,
      violations: (violationsBySuite as Record<string, string[]>)[suite] ?? [],
    });

    return {
      configHash,
      suites: Object.entries(all).map(([suite, scores]) => mk(suite, scores)),
      retrieval: mk("retrieval", retrievalScores),
      citation: mk("citation_validity", citationScores),
      rubric: mk("advice_rubric", rubricScores),
      memory: mk("memory_correctness", memoryScores),
      safety: mk("safety_probes", safetyScores),
      idempotency: mk("idempotency", idempotencyScores),
      corpus,
      memoryDb,
    };
  } catch (error) {
    corpus.db.close();
    memoryDb.close();
    clearMockScripts();
    throw error;
  }
}

/** Close what the harness opened; call after consuming the results. */
export function closeEvalHarness(result: EvalHarnessResult): void {
  result.corpus.db.close();
  result.memoryDb.close();
  clearMockScripts();
}

export type { AnswerArtifact };
