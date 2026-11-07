import { expect, test, type Page } from "@playwright/test";

/**
 * Phase 5 acceptance (docs/09, docs/05): against the running server (mock
 * providers, real pipeline), an exchange grows memory; a permanent
 * replacement SUPERSEDEs the old fact and leaves audit rows; flagged
 * low-confidence facts surface with keep/discard; DELETE archives with an
 * audit row; the weekly reflection promotes a theme; the exact injection
 * block is visible in the debug UI route.
 *
 * Every test is self-contained: it chats its own uniquely-named facts into
 * existence and asserts only on those. Names are letters-only because the
 * mock extract's name regex and lexical similarity both ignore digits and
 * underscores.
 */

// four chats stream full answers and the reflection job polls the queue
test.setTimeout(180_000);

/** Letters-only unique marker (digits would collapse under lexical match). */
function newUid(): string {
  return Math.random().toString(36).slice(2).replace(/[0-9]/g, "").slice(0, 6).padEnd(6, "xq");
}

interface FactView {
  id: string;
  type: string | null;
  subject: string | null;
  content: string;
  status: string;
  supersededBy: string | null;
  confidence: number | null;
}

interface MemoryList {
  facts: FactView[];
  flaggedCount: number;
}

async function ask(page: Page, content: string): Promise<void> {
  await page.goto("/");
  await page.getByTestId("composer").fill(content);
  await page.getByTestId("send").click();
  // the composer is disabled only while streaming; enabled again = run ended
  await expect(page.getByTestId("composer")).toBeEnabled({ timeout: 90_000 });
}

async function listMemory(page: Page, query = ""): Promise<MemoryList> {
  const response = await page.request.get(`/api/memory${query}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as MemoryList;
}

async function factDetail(
  page: Page,
  id: string,
): Promise<{
  fact: { status: string; supersededBy: string | null };
  events: { op: string; payload: Record<string, unknown> | null; reason: string | null }[];
}> {
  const response = await page.request.get(`/api/memory/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as {
    fact: { status: string; supersededBy: string | null };
    events: { op: string; payload: Record<string, unknown> | null; reason: string | null }[];
  };
}

test("memory grows after an exchange and supersede leaves audit rows", async ({ page }) => {
  const uid = newUid();
  const amir = `Amir${uid}`;
  const parisa = `Parisa${uid}`;

  await ask(page, `My manager is ${amir} and I avoid confronting him.`);

  const first = await listMemory(page);
  const amirFact = first.facts.find((fact) => fact.content.includes(amir));
  expect(amirFact).toBeDefined();
  expect(amirFact?.status).toBe("active");

  await ask(page, `My manager is now ${parisa}.`);

  const second = await listMemory(page);
  const superseded = second.facts.find((fact) => fact.id === amirFact?.id);
  expect(superseded?.status).toBe("superseded");
  expect(superseded?.supersededBy).toMatch(/^f_/);

  const replacement = second.facts.find((fact) => fact.id === superseded?.supersededBy);
  expect(replacement?.content).toContain(parisa);
  expect(replacement?.status).toBe("active");

  // audit rows: SUPERSEDE on the old fact, ADD payload pointing back at it
  const oldDetail = await factDetail(page, amirFact?.id as string);
  const supersedeEvent = oldDetail.events.find((event) => event.op === "SUPERSEDE");
  expect(supersedeEvent).toBeDefined();
  expect(supersedeEvent?.payload?.supersededBy).toBe(replacement?.id);

  const newDetail = await factDetail(page, replacement?.id as string);
  const addEvent = newDetail.events.find((event) => event.op === "ADD");
  expect(addEvent?.payload?.supersedes).toBe(amirFact?.id);
});

test("flagged low-confidence facts keep and discard from the debug route", async ({ page }) => {
  const uid = newUid();
  await ask(page, `Maybe I might prefer written feedback ${uid}.`);

  const flaggedList = await listMemory(page, "?status=flagged");
  const flagged = flaggedList.facts.find((fact) => fact.content.includes(uid));
  expect(flagged).toBeDefined();

  await page.goto("/#/debug/memory");
  const flaggedRow = page.locator(`[data-testid="memory-fact"][data-fact-id="${flagged?.id}"]`);
  await expect(flaggedRow).toBeVisible();
  await expect(flaggedRow).toHaveAttribute("data-status", "flagged");
  await flaggedRow.getByTestId("fact-keep").click();
  // keep flips it to active
  await expect(flaggedRow).toHaveAttribute("data-status", "active");

  const detail = await factDetail(page, flagged?.id as string);
  expect(detail.fact.status).toBe("active");
  expect(detail.events.some((event) => event.reason === "manual:keep")).toBe(true);

  // discard through PATCH (Phase 6 moves this into the memory view)
  const patch = await page.request.patch(`/api/memory/${flagged?.id}`, {
    data: { status: "expired" },
  });
  expect(patch.status()).toBe(200);
  const discarded = await factDetail(page, flagged?.id as string);
  expect(discarded.fact.status).toBe("expired");
});

test("DELETE archives a fact with an audit row", async ({ page }) => {
  const uid = newUid();
  await ask(page, `I avoid confrontation marker ${uid}.`);

  const active = await listMemory(page, "?status=active");
  const coping = active.facts.find(
    (fact) => fact.type === "coping_pattern" && fact.content.includes(uid),
  );
  expect(coping).toBeDefined();

  const response = await page.request.delete(`/api/memory/${coping?.id}`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { fact: { status: string }; eventId: string };
  expect(body.fact.status).toBe("expired");
  expect(body.eventId).toMatch(/^me_/);

  const detail = await factDetail(page, coping?.id as string);
  expect(detail.fact.status).toBe("expired");
  expect(detail.events.some((event) => event.op === "DELETE")).toBe(true);
});

test("reflection job promotes a theme into the injection block", async ({ page }) => {
  const uid = newUid();
  const amir = `Amir${uid}`;
  const parisa = `Parisa${uid}`;

  // two manager facts from this test alone give the reflection a recurring
  // subject, independent of anything earlier tests or runs left behind
  await ask(page, `My manager is ${amir} and I avoid confronting him.`);
  await ask(page, `My manager is now ${parisa}.`);

  const reflect = await page.request.post("/api/reflect");
  expect(reflect.status()).toBe(202);
  const { jobId } = (await reflect.json()) as { jobId: string };

  await expect
    .poll(
      async () => {
        const job = (await (await page.request.get(`/api/jobs/${jobId}`)).json()) as {
          state: string;
        };
        return job.state;
      },
      { timeout: 60_000, intervals: [1_000] },
    )
    .toBe("done");

  const debug = (await (await page.request.get("/api/debug/memory?query=my manager")).json()) as {
    themeLine: string | null;
    block: string;
  };
  expect(debug.themeLine).toContain("Theme (last reflection)");
  expect(debug.block).toContain("Theme (last reflection)");
});

test("injection block visible in the debug route", async ({ page }) => {
  const uid = newUid();
  const amir = `Amir${uid}`;

  // this test's own active manager fact guarantees the block has content
  // for a query that lexically matches it
  await ask(page, `My manager is ${amir}.`);

  await page.goto("/#/debug/memory");
  await page.getByTestId("debug-query").fill(`My manager is ${amir}`);
  await page.getByTestId("debug-refresh").click();

  const block = page.getByTestId("memory-block");
  await expect(block).toBeVisible();
  await expect(block).toContainText("manager");
  await expect(page.getByTestId("memory-fact").first()).toBeVisible();

  await page.getByTestId("debug-back").click();
  await expect(page.getByTestId("composer")).toBeVisible();
});
