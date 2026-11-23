import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

/**
 * Discover (docs/10): choose one thinking from an ingested source, hear the
 * agent open, reply, ask for the passage, and leave. MOCK_PROVIDERS only.
 */

test.setTimeout(180_000);

const OPENING = "How's your day going?";
const DECLINE = "Leaving this thinking here. Your read can stand.";

function newUid(): string {
  return Math.random().toString(36).slice(2).replace(/[0-9]/g, "").slice(0, 6).padEnd(6, "xq");
}

async function uploadFixture(page: Page, mentorName: string): Promise<void> {
  await page.getByTestId("mentor-name").fill(mentorName);
  await page.getByTestId("mentor-create").click();
  await expect(page.getByTestId("mentor-card").filter({ hasText: mentorName })).toBeVisible();
  await page.getByTestId("source-mentor").selectOption({ label: mentorName });
  await page
    .getByTestId("source-upload")
    .setInputFiles(path.join(process.cwd(), "fixtures", "phase2", "notes.md"));
  await page.getByTestId("source-submit").click();
  const card = page
    .getByTestId("mentor-card")
    .filter({ hasText: mentorName })
    .getByTestId("source-card");
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute("data-status", "ready", { timeout: 120_000 });
  // The mock extractor does not emit knowledge units (unknown passage ids are
  // dropped). Live ingest does. Seed one thinking on a real passage so the
  // picker has something to choose, without changing retrieval for other specs.
  seedThinking(mentorName);
}

function seedThinking(mentorName: string): void {
  const code = `
    import { Database } from "bun:sqlite";
    const mentor = ${JSON.stringify(mentorName)};
    const db = new Database("data/e2e.sqlite");
    db.exec("PRAGMA busy_timeout = 5000");
    const source = db.query(
      "SELECT s.id AS id FROM sources s JOIN mentors m ON m.id = s.mentor_id WHERE m.name = ?",
    ).get(mentor) as { id: string } | null;
    if (!source) throw new Error("source missing for " + mentor);
    const passage = db.query(
      "SELECT id, text FROM passages WHERE source_id = ? AND is_current = 1 ORDER BY line_from ASC LIMIT 1",
    ).get(source.id) as { id: string; text: string } | null;
    if (!passage) throw new Error("passage missing");
    const fact = String(passage.text).replace(/\\s+/g, " ").trim().slice(0, 180);
    const id = "k_e2e_" + String(source.id).slice(-12);
    db.query(
      "INSERT INTO knowledge_units (id, source_id, passage_ids, fact, keywords, entities, locators, related, model, prompt_version, usage, hash, is_current, created_at) VALUES (?, ?, ?, ?, '[]', '[]', '[]', '[]', 'e2e', 'e2e', '{}', ?, 1, ?)",
    ).run(id, source.id, JSON.stringify([passage.id]), fact, id, new Date().toISOString());
    db.close();
  `;
  execFileSync("bun", ["-e", code], { cwd: process.cwd(), stdio: "inherit" });
}

test("discover: choose a thinking, open, reply, show the passage, leave", async ({ page }) => {
  const mentorName = `Discover ${newUid()}`;
  await page.goto("/");
  await page.getByTestId("nav-sources").click();
  await uploadFixture(page, mentorName);

  await page.getByTestId("nav-discover").click();
  await expect(page.getByTestId("discover-search")).toBeVisible();
  await page.getByTestId("discover-search").fill(mentorName);
  const thinking = page.getByTestId("discover-thinking").first();
  await expect(thinking).toBeVisible();
  await expect(thinking).toContainText(mentorName);
  await thinking.getByTestId("discover-choose").click();

  const target = page.getByTestId("discover-target");
  await expect(target).toBeVisible();
  await expect(target).toContainText(mentorName);
  await expect(page.getByTestId("discover-lang-en")).toBeVisible();
  await expect(page.getByTestId("discover-lang-fa")).toBeVisible();
  await expect(target).toHaveAttribute("data-status", "active");
  await expect(page.getByTestId("msg-assistant").first()).toContainText(OPENING, { timeout: 30_000 });
  await expect(page.getByTestId("msg-assistant").first()).not.toContainText("mentor claim");
  await expect(page.getByTestId("composer")).toBeEnabled();
  await page.getByTestId("discover-trace").first().click();
  const tracePanel = page.getByTestId("discover-trace-panel");
  await expect(tracePanel).toBeVisible();
  await expect(tracePanel).toContainText("join");
  await page.getByTestId("discover-trace-close").click();
  await expect(tracePanel).toHaveCount(0);

  await page
    .getByTestId("composer")
    .fill("I am in the middle of a launch review and I keep defending the plan.");
  await page.getByTestId("send").click();
  await expect(page.getByTestId("composer")).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByTestId("msg-assistant")).toHaveCount(2);

  await page.getByTestId("discover-show").click();
  const chip = page.getByTestId("citation-chip").first();
  await expect(chip).toBeVisible({ timeout: 60_000 });
  expect(await chip.getAttribute("data-passage-id")).toMatch(/^p_/);

  await page.getByTestId("discover-leave").click();
  await expect(page.getByTestId("thread")).toContainText(DECLINE);
  await expect(target).toHaveAttribute("data-status", "declined");
  await expect(page.getByTestId("composer")).toBeDisabled();
});
