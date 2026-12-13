import { expect, test } from "@playwright/test";

test("registration, login and logout use the configured Auth service", async ({ page, context }) => {
  await page.goto("/register");
  await page.getByLabel("Email address").fill("test@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("example-test-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Check your email for the confirmation link.")).toBeVisible();

  await page.goto("/login");
  await page.getByLabel("Email address").fill("test@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("example-test-password");
  const sessionResponse = page.waitForResponse((response) => response.url().endsWith("/auth/session") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Log in", exact: true }).click();
  expect((await sessionResponse).status()).toBe(200);
  await expect(page).toHaveURL(/\/workspace/, { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Create a workspace" })).toBeVisible({ timeout: 15_000 });
  expect((await context.cookies()).find((cookie) => cookie.name === "jebi-refresh")?.httpOnly).toBe(true);
  const toggle = page.getByRole("button", { name: "Open navigation" });
  if (await toggle.isVisible()) await toggle.click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/workspace/documents");
  await expect(page).toHaveURL(/\/login/);
});

test("password recovery exchanges the confirmation code before updating an account", async ({ page }) => {
  await page.goto("/forgot-password");
  await page.getByLabel("Email address").fill("test@example.invalid");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText("If the address is registered, a password reset link will arrive shortly.")).toBeVisible();
  await page.goto("/auth/callback?next=/reset-password&code=fixture-code");
  await expect(page).toHaveURL(/\/reset-password/);
  await page.getByLabel("Password", { exact: true }).fill("new-example-password");
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page).toHaveURL(/\/workspace/);
});
