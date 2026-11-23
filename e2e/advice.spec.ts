import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Phase 4 acceptance (docs/09): against the running server (mock providers,
 * seeded fixture corpus, real UI), the advisor flow shows >=2 mentor
 * perspectives and >=2 verified citation chips; assess asks <=2 questions
 * and renders no options; an uncovered question lands in outside mode; the
 * deliberately fabricated mock quote produces no chip.
 */

const FAKE_QUOTE = "The wings of strategy unfold only at dawn.";
const ADVICE_QUESTION =
  "I must make a decision about my plan at work, and my patience and temper are gone with my team.";
const OUTSIDE_QUESTION = "How do quantum futures change tax law compliance?";

// corpus seeding polls the ingest worker (2s poll interval) and three advice
// runs stream full answers; the 30s default is too tight.
test.setTimeout(180_000);

async function createMentor(request: APIRequestContext, name: string): Promise<string> {
  const response = await request.post("/api/mentors", { data: { name } });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { id: string };
  return body.id;
}

async function uploadFixture(
  request: APIRequestContext,
  mentorId: string,
  fileName: string,
  mimeType: string,
): Promise<string> {
  const bytes = readFileSync(path.join(process.cwd(), "fixtures", "phase2", fileName));
  const response = await request.post("/api/sources", {
    multipart: {
      mentorId,
      file: { name: fileName, mimeType, buffer: bytes },
    },
  });
  expect([200, 201]).toContain(response.status());
  const body = (await response.json()) as { sourceId: string };
  return body.sourceId;
}

async function waitUntilReady(request: APIRequestContext, sourceId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await request.get(`/api/sources/${sourceId}`);
        expect(response.status()).toBe(200);
        const body = (await response.json()) as { status: string };
        return body.status;
      },
      { timeout: 60_000, intervals: [1_000] },
    )
    .toBe("ready");
}

test.beforeAll(async ({ request }) => {
  const sun = await createMentor(request, `Sun Tzu ${Date.now()}`);
  const seneca = await createMentor(request, `Seneca ${Date.now()}`);
  const notesId = await uploadFixture(request, sun, "notes.md", "text/markdown");
  const captionsId = await uploadFixture(request, seneca, "captions.vtt", "text/vtt");
  await waitUntilReady(request, notesId);
  await waitUntilReady(request, captionsId);
});

/** Send a message and resolve when the assistant finished streaming. */
async function ask(page: Page, mode: "advice" | "assess", content: string): Promise<void> {
  await page.goto("/");
  await page.getByTestId(`mode-${mode}`).click();
  await page.getByTestId("composer").fill(content);
  await page.getByTestId("send").click();
  // the composer is disabled only while streaming; enabled again = run ended
  // (the send button stays disabled: the draft is cleared after send)
  await expect(page.getByTestId("composer")).toBeEnabled({ timeout: 90_000 });
  await expect(page.getByTestId("msg-assistant").last()).not.toContainText("working...");
}

function assistantText(page: Page): Promise<string> {
  return page.getByTestId("msg-assistant").last().innerText();
}

/** The last assistant message, with prose rendered as markdown (docs/10). */
function lastAssistant(page: Page) {
  return page.getByTestId("msg-assistant").last();
}

test("advice: >=2 mentor perspectives and >=2 verified citation chips", async ({ page }) => {
  await ask(page, "advice", ADVICE_QUESTION);

  // markdown rendering: perspective and options sections render as headers,
  // so assert on rendered h3 headings rather than the raw "###" source text
  const message = lastAssistant(page);
  await expect(message.locator("h3").filter({ hasText: "Sun Tzu" })).toHaveCount(1);
  await expect(message.locator("h3").filter({ hasText: "Seneca" })).toHaveCount(1);
  await expect(message.locator("h3").filter({ hasText: "Options" })).toHaveCount(1);
  await expect(message).toContainText("Which part");

  const chips = page.getByTestId("citation-chip");
  expect(await chips.count()).toBeGreaterThanOrEqual(2);
  for (let index = 0; index < (await chips.count()); index += 1) {
    const chip = chips.nth(index);
    const passageId = await chip.getAttribute("data-passage-id");
    expect(passageId).toMatch(/^p_/);
    // Notes hide page 1 (docs/10). A pdf or a later page still shows "p."
    const label = (await chip.innerText()) ?? "";
    expect(label.includes("p.") || /\blines?\b/.test(label)).toBe(true);
    // the fabricated mock quote must never surface as a citation chip
    expect(await chip.getAttribute("title")).not.toContain(FAKE_QUOTE);
  }

  // a chip opens the citation panel with the stored passage (ANCHOR: passage
  // rows are the only citable evidence)
  await chips.first().click();
  await expect(page.getByTestId("citation-panel")).toBeVisible();
  const panelText = await page.getByTestId("citation-panel").innerText();
  expect(panelText.length).toBeGreaterThan(20);
  await page.getByTestId("citation-panel-close").click();
  await expect(page.getByTestId("citation-panel")).toHaveCount(0);
});

test("assess: at most 2 questions and no options section", async ({ page }) => {
  await ask(page, "assess", ADVICE_QUESTION);

  const message = lastAssistant(page);
  // code-enforced (not prompt-enforced): assess strips the options section,
  // so no rendered "Options" heading may appear
  await expect(message.locator("h3").filter({ hasText: "Options" })).toHaveCount(0);
  const text = await assistantText(page);
  const questionCount = (text.match(/\?/g) ?? []).length;
  expect(questionCount).toBeLessThanOrEqual(2);
  // still grounded in the corpus: the assessment cites what was read
  expect(text).toContain("Sun Tzu");
});

test("outside: an uncovered question admits the corpus does not cover it", async ({ page }) => {
  await ask(page, "advice", OUTSIDE_QUESTION);

  const text = await assistantText(page);
  expect(text).toContain("does not cover");
  // no fabricated evidence for questions outside the corpus
  await expect(page.getByTestId("citation-chip")).toHaveCount(0);
});
