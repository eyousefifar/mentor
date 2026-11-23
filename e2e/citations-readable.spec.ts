import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";

/**
 * An address the model copies as `(p_… | s_… | L81-85)` must render as the
 * mentor, title, and lines, and open that indexed passage. Runs after the
 * journey spec (filename order) and deletes the source it uploaded.
 */

const DB_PATH = process.env.CITE_DB ?? path.join(process.cwd(), "data", "e2e.sqlite");
const QUOTE = "What the scouts report is a rumor until the ground confirms it";

function sse(parts: unknown[]): string {
  return `${parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("")}data: [DONE]\n\n`;
}

async function waitReady(request: APIRequestContext, sourceId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await request.get(`/api/sources/${sourceId}`);
        if (!response.ok()) return "missing";
        const body = (await response.json()) as { status?: string };
        return body.status ?? "missing";
      },
      { timeout: 60_000 },
    )
    .toBe("ready");
}

function passageRow(sourceId: string): { id: string; lineFrom: number; lineTo: number } {
  const raw = execFileSync(
    "sqlite3",
    [
      DB_PATH,
      `SELECT id || '|' || line_from || '|' || line_to FROM passages WHERE source_id = '${sourceId}' AND text LIKE '%scouts report%' LIMIT 1`,
    ],
    { encoding: "utf8" },
  ).trim();
  const [id, lineFrom, lineTo] = raw.split("|");
  if (!id?.startsWith("p_")) throw new Error(`no passage row for ${sourceId} in ${DB_PATH}`);
  return { id, lineFrom: Number(lineFrom), lineTo: Number(lineTo) };
}

test("an inline passage address is readable and opens the passage", async ({ page, request }) => {
  const mentorName = `Cite ${Date.now().toString(36)}`;
  const created = await request.post("/api/mentors", { data: { name: mentorName } });
  expect(created.status()).toBe(201);
  const mentorId = ((await created.json()) as { id: string }).id;

  const uploaded = await request.post("/api/sources", {
    multipart: {
      mentorId,
      file: {
        name: "notes.md",
        mimeType: "text/markdown",
        buffer: readFileSync(path.join(process.cwd(), "fixtures", "phase2", "notes.md")),
      },
    },
  });
  expect(uploaded.status()).toBe(201);
  const sourceId = ((await uploaded.json()) as { sourceId: string }).sourceId;
  try {
    await waitReady(request, sourceId);
    const passage = passageRow(sourceId);

    await page.goto("/");
    await page.route("**/api/chat", async (route) => {
      const text =
        `(${passage.id} | s_wxZuHS8zT6_b | L${passage.lineFrom}-${passage.lineTo}) — یعنی از قبل بدانی هدف رابطه چیست. «${QUOTE}»`;
      const body = sse([
        { type: "start", messageId: "m_cite" },
        { type: "start-step" },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", delta: text },
        { type: "text-end", id: "t1" },
        {
          type: "data-citation",
          data: {
            passageId: passage.id,
            mentor: mentorName,
            quote: QUOTE,
            sourceTitle: "notes.md",
            kind: "markdown",
            locators: [{ page: 1, lineFrom: passage.lineFrom, lineTo: passage.lineTo }],
          },
        },
        { type: "finish-step" },
        { type: "finish" },
      ]);
      await route.fulfill({
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          "x-vercel-ai-ui-message-stream": "v1",
        },
        body,
      });
    });

    await page.getByTestId("composer").fill("Where should I look before I move?");
    await page.getByTestId("send").click();

    const answer = page.getByTestId("msg-assistant");
    await expect(answer.getByText("یعنی از قبل بدانی هدف رابطه چیست")).toBeVisible();
    await expect(answer.getByTestId("msg-markdown")).not.toContainText(/p_[0-9a-f]{8}/);
    await expect(answer.getByTestId("msg-markdown")).not.toContainText("s_wxZuHS8zT6_b");

    const ref = answer.getByTestId("citation-ref");
    await expect(ref).toContainText(mentorName);
    await expect(ref).toContainText("notes.md");
    await expect(ref).toContainText(`lines ${passage.lineFrom}–${passage.lineTo}`);
    await expect(ref).not.toContainText(passage.id);

    await ref.click();
    const panel = page.getByTestId("citation-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(mentorName);
    await expect(panel).toContainText("notes.md");
    await expect(panel).toContainText(`lines ${passage.lineFrom}–${passage.lineTo}`);
    await expect(panel).not.toContainText(passage.id);
    const highlight = page.getByTestId("citation-highlight");
    await expect(highlight).toBeVisible();
    expect((await highlight.innerText()).replace(/\s+/g, " ")).toContain("scouts report");
    await page.getByTestId("citation-panel-close").click();
    await expect(panel).toHaveCount(0);
  } finally {
    await request.delete(`/api/sources/${sourceId}`);
  }
});
