import path from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Sources manager: one picker can queue several files, and delete removes
 * that source's card. The cascade (rows, projections, upload bytes) is
 * covered in src/api/sources.test.ts. This spec only drives the screen.
 */
test("sources: several files upload together and one source can be deleted", async ({ page }) => {
  page.on("dialog", () => {
    throw new Error("browser dialog");
  });
  const mentorName = `Batch ${Date.now().toString(36)}`;
  await page.goto("/");
  await page.getByTestId("nav-sources").click();
  await page.getByTestId("mentor-name").fill(mentorName);
  await page.getByTestId("mentor-create").click();

  const mentor = page.getByTestId("mentor-card").filter({ hasText: mentorName });
  await expect(mentor).toBeVisible();
  await page.getByTestId("source-mentor").selectOption({ label: mentorName });
  await page.getByTestId("source-upload").setInputFiles([
    path.join(process.cwd(), "fixtures", "phase2", "notes.md"),
    path.join(process.cwd(), "fixtures", "phase2", "captions.vtt"),
  ]);
  await page.getByTestId("source-submit").click();

  const cards = mentor.getByTestId("source-card");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toHaveAttribute("data-status", "ready", { timeout: 120_000 });
  await expect(cards.nth(1)).toHaveAttribute("data-status", "ready", { timeout: 120_000 });

  const notes = cards.filter({ hasText: "notes.md" });
  const notesDelete = notes.getByTestId("source-delete");
  await notesDelete.click();
  await expect(notesDelete).toHaveAttribute("data-armed", "true");
  await notesDelete.click();
  await expect(cards).toHaveCount(1);
  await expect(cards.filter({ hasText: "notes.md" })).toHaveCount(0);
  await expect(cards.filter({ hasText: "captions.vtt" })).toHaveCount(1);

  const captionsDelete = cards.getByTestId("source-delete");
  await captionsDelete.click();
  await cards.getByTestId("source-delete-cancel").click();
  await expect(captionsDelete).toHaveAttribute("data-armed", "false");
  await expect(cards).toHaveCount(1);

  // Drop the remaining source so a reused e2e server does not keep this corpus.
  await cards.getByTestId("source-select").check();
  const bulk = page.getByTestId("source-bulk-delete");
  await bulk.click();
  await expect(bulk).toHaveAttribute("data-armed", "true");
  await bulk.click();
  await expect(mentor.getByText("no sources yet")).toBeVisible();

  const mentorDelete = mentor.getByTestId("mentor-delete");
  await mentorDelete.click();
  await expect(mentorDelete).toHaveAttribute("data-armed", "true");
  await mentorDelete.click();
  await expect(page.getByTestId("mentor-card").filter({ hasText: mentorName })).toHaveCount(0);

  const reset = page.getByTestId("library-reset");
  await reset.click();
  await expect(reset).toHaveAttribute("data-armed", "true");
  await reset.click();
  await expect(page.getByText("no mentors yet")).toBeVisible();
});
