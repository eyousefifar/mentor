import { expect, test } from "@playwright/test";

test("GET /api/health serves ok", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.ok).toBe(true);
  expect(body.service).toBe("mentor");
});

test("empty shell renders the composer", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("send")).toBeVisible();
  await expect(page.getByTestId("mode-advice")).toBeVisible();
});
