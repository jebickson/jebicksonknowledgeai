import { expect, test, type Page } from "@playwright/test";

async function section(page: Page, title: string) {
  const toggle = page.getByRole("button", { name: "Open navigation" });
  if (await toggle.isVisible()) await toggle.click();
  await page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: title, exact: true }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible({ timeout: 15_000 });
}

test("public demo supports cited answers, text search and report downloads", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: /try (the )?demo/i }).first().click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Sample data and deterministic answers")).toBeVisible();
  await section(page, "AI Assistant");
  await page.getByRole("button", { name: "What should new hires do in their first week?" }).click();
  await expect(page.getByText(/Managers schedule a 30-day check-in\./).first()).toBeVisible();
  await page.getByRole("button", { name: /Employee Handbook/ }).first().click();
  await expect(page.getByRole("dialog", { name: "Employee Handbook" })).toBeVisible();
  await expect(page.getByRole("dialog").getByText(/New hires spend their first week/)).toBeVisible();
  await page.getByRole("button", { name: "Close dialog" }).click();

  await section(page, "Semantic Search");
  await page.getByLabel("Search knowledge").fill("incident commander");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("button", { name: "Security Playbook", exact: true })).toBeVisible();

  await section(page, "Reports");
  const transfer = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export Product pilot brief as Markdown" }).click();
  expect((await transfer).suggestedFilename()).toMatch(/\.md$/);
});

test("navigation fits the viewport and the private workspace is protected", async ({ page }) => {
  await page.goto("/demo");
  await section(page, "Documents");
  await expect(page.getByRole("heading", { name: "Documents", exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.goto("/workspace/assistant");
  await expect(page).toHaveURL(/\/login/);
});
