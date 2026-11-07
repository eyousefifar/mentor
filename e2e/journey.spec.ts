import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * Phase 6 acceptance (docs/09, docs/10): the full journey against fixtures
 * under MOCK_PROVIDERS=1 - upload two sources through the sources manager,
 * ask on the chat thread, open a citation chip (data-passage-id) and match
 * the panel highlight to the stored quote, grow memory across a second
 * session, and see the jobs queue. Screenshots for empty, streaming,
 * citation, sources, memory, jobs, and dark land in runs/<ts>/.
 */

// uploads poll the ingest worker (2s poll) and three advice runs stream
// full answers; the 30s default is too tight.
test.setTimeout(240_000);

const ADVICE_QUESTION =
  "I must make a decision about my plan at work, and my patience and temper are gone with my team.";
const MEMORY_QUESTION_SEED = "Maybe I might prefer written feedback";

/** Letters-only unique marker (digits would collapse under lexical match). */
function newUid(): string {
  return Math.random().toString(36).slice(2).replace(/[0-9]/g, "").slice(0, 6).padEnd(6, "xq");
}

function makeShots(): (name: string) => string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join("runs", `journey-${stamp}`);
  mkdirSync(dir, { recursive: true });
  return (name: string) => path.join(dir, `${name}.png`);
}

async function memoryFactCount(page: Page): Promise<number> {
  const response = await page.request.get("/api/memory");
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { facts: { id: string }[] };
  return body.facts.length;
}

/** Send a message and resolve when the assistant finished streaming. */
async function ask(page: Page, content: string): Promise<void> {
  await page.getByTestId("composer").fill(content);
  await page.getByTestId("send").click();
  // composer is disabled only while streaming; enabled again = run ended
  await expect(page.getByTestId("composer")).toBeEnabled({ timeout: 90_000 });
}

/** Create a mentor and ingest a fixture file through the sources manager UI. */
async function uploadFixture(
  page: Page,
  mentorName: string,
  fileName: string,
): Promise<void> {
  await page.getByTestId("mentor-name").fill(mentorName);
  await page.getByTestId("mentor-create").click();
  await expect(page.getByTestId("mentor-card").filter({ hasText: mentorName })).toBeVisible();

  await page.getByTestId("source-mentor").selectOption({ label: mentorName });
  await page
    .getByTestId("source-upload")
    .setInputFiles(path.join(process.cwd(), "fixtures", "phase2", fileName));
  await page.getByTestId("source-submit").click();

  const card = page
    .getByTestId("mentor-card")
    .filter({ hasText: mentorName })
    .getByTestId("source-card");
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute("data-status", "ready", { timeout: 120_000 });
}

test("journey: upload, ask, cite, remember, jobs", async ({ page }) => {
  const uid = newUid();
  const mentorA = `Marcus ${uid}`;
  const mentorB = `Epictetus ${uid}`;
  const shot = makeShots();

  // ---- empty chat (dark default) ----
  await page.goto("/");
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("mode-advice")).toBeVisible();
  await page.screenshot({ path: shot("01-chat-empty"), fullPage: true });

  // ---- sources manager: two mentors, two fixture uploads ----
  await page.getByTestId("nav-sources").click();
  await expect(page.getByTestId("mentor-name")).toBeVisible();
  await page.screenshot({ path: shot("02-sources-empty") });

  await uploadFixture(page, mentorA, "notes.md");
  await uploadFixture(page, mentorB, "captions.vtt");

  // ingest progress shows coverage once ready
  const readyProgress = page
    .getByTestId("mentor-card")
    .filter({ hasText: mentorA })
    .getByTestId("ingest-progress");
  await expect(readyProgress).toContainText("passages");
  await page.screenshot({ path: shot("03-sources"), fullPage: true });

  // ---- chat: streaming state, then the full answer ----
  await page.getByTestId("nav-chat").click();
  await expect(page.getByTestId("composer")).toBeVisible();
  await page.getByTestId("composer").fill(ADVICE_QUESTION);
  await page.getByTestId("send").click();
  await expect(page.getByTestId("composer")).toBeDisabled({ timeout: 10_000 });
  await page.screenshot({ path: shot("04-chat-streaming") });
  await expect(page.getByTestId("composer")).toBeEnabled({ timeout: 90_000 });

  const chips = page.getByTestId("citation-chip");
  expect(await chips.count()).toBeGreaterThanOrEqual(2);

  // ---- citation chip opens the panel; highlight equals the stored quote ----
  const chip = chips.first();
  const passageId = await chip.getAttribute("data-passage-id");
  expect(passageId).toMatch(/^p_/);
  const quote = ((await chip.getAttribute("title")) ?? "").replace(/\s+/g, " ").trim();
  expect(quote.length).toBeGreaterThan(10);
  await chip.click();
  const panel = page.getByTestId("citation-panel");
  await expect(panel).toBeVisible();
  const highlight = page.getByTestId("citation-highlight");
  await expect(highlight).toBeVisible();
  const highlightText = (await highlight.innerText()).replace(/\s+/g, " ").trim();
  expect(highlightText.toLowerCase()).toBe(quote.toLowerCase());
  // docs/10 panel interaction: the "open related KNUs" link expands the
  // derived knowledge units for this passage (empty corpus shows the fallback)
  await page.getByTestId("citation-knus").click();
  await expect(page.getByTestId("citation-knu-list")).toBeVisible();
  await page.screenshot({ path: shot("05-citation-panel") });
  await page.getByTestId("citation-panel-close").click();
  await expect(panel).toHaveCount(0);

  // ---- second session: reload -> new session -> memory grows ----
  const factsBefore = await memoryFactCount(page);
  await page.reload();
  await expect(page.getByTestId("composer")).toBeVisible();
  await ask(page, `${MEMORY_QUESTION_SEED} ${uid}.`);
  const factsAfter = await memoryFactCount(page);
  expect(factsAfter).toBeGreaterThan(factsBefore);

  // ---- memory view: the flagged fact keeps from the full memory view ----
  await page.getByTestId("nav-memory").click();
  const flaggedRow = page
    .locator('[data-testid="memory-fact"][data-status="flagged"]')
    .filter({ hasText: uid });
  await expect(flaggedRow).toHaveCount(1);
  await page.screenshot({ path: shot("06-memory"), fullPage: true });
  const factId = await flaggedRow.getAttribute("data-fact-id");
  expect(factId).toMatch(/^f_/);
  await flaggedRow.getByTestId("fact-keep").click();
  // the row persists; only its status flips (status selector would detach)
  const keptRow = page.locator(`[data-testid="memory-fact"][data-fact-id="${factId}"]`);
  await expect(keptRow).toHaveAttribute("data-status", "active");

  // ---- jobs view: ingest (and reflection) work shows up ----
  await page.getByTestId("nav-jobs").click();
  await expect(page.getByTestId("job-row").first()).toBeVisible();
  const ingestRows = page.getByTestId("job-row").filter({ hasText: "ingest_source" });
  await expect(ingestRows.first()).toContainText("done");
  // docs/10 screen 4: under MOCK_PROVIDERS the host probe is skipped honestly
  await expect(page.getByTestId("host-status")).toContainText("mock, no probe");
  await page.screenshot({ path: shot("07-jobs"), fullPage: true });

  // ---- dark theme shot + toggle round trip ----
  await page.getByTestId("nav-chat").click();
  await expect(page.getByTestId("composer")).toBeVisible();
  await page.screenshot({ path: shot("08-dark"), fullPage: true });
  await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).toHaveClass(/light/);
  await page.screenshot({ path: shot("09-light"), fullPage: true });
  await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).not.toHaveClass(/light/);
});
