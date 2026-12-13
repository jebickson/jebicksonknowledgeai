import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("registration, login and logout use the configured Auth service", async ({ page, context }) => {
  await page.goto("/register");
  await page.getByLabel("Email address").fill("test@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("example-test-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText(/Check your email for the confirmation link/)).toBeVisible();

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
  await page.goto("/auth/callback?next=/reset-password&code=fixture-recovery-code");
  await expect(page).toHaveURL(/\/reset-password/);
  await page.getByLabel("Password", { exact: true }).fill("new-example-password");
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page).toHaveURL(/\/login\?callback=password-updated/);
  await expect(page.getByText("Your password was updated. Log in with your new password.")).toBeVisible();
});

test("resend exchanges a PKCE code and duplicate signup preserves the pending verifier", async ({ page, context }) => {
  await page.goto("/login");
  await page.getByLabel("Email address").fill("test@example.invalid");
  await page.getByRole("button", { name: "Resend confirmation email" }).click();
  await expect(page.getByText(/If this address has a pending registration/)).toBeVisible();
  const verifier = (await context.cookies()).find((cookie) => cookie.name === "jebi-pkce")?.value;
  expect(verifier).toBeTruthy();

  await page.goto("/register");
  await page.getByLabel("Email address").fill("duplicate@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("example-test-password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText(/Check your email for the confirmation link/)).toBeVisible();
  expect((await context.cookies()).find((cookie) => cookie.name === "jebi-pkce")?.value).toBe(verifier);
  await page.goto("/auth/callback?code=fixture-signup-code&next=https%3A%2F%2Fexample.invalid");
  await expect(page).toHaveURL(/\/workspace/);
});

test("a token hash works in a fresh browser and is consumed only on confirmation", async ({ page, browser }, info) => {
  const url = "/auth/callback?type=email&token_hash=fixture_signup_" + randomUUID();
  const scanner = await browser.newContext({ baseURL: info.project.use.baseURL });
  try {
    const scan = await scanner.newPage();
    await scan.goto(url);
    await expect(scan).toHaveURL(/\/auth\/confirm$/);
  } finally {
    await scanner.close();
  }
  await page.goto(url);
  await expect(page).toHaveURL(/\/auth\/confirm$/);
  await page.getByRole("button", { name: "Confirm email", exact: true }).click();
  await expect(page).toHaveURL(/\/workspace/);
  await page.goto(url);
  await page.getByRole("button", { name: "Confirm email", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "expired or was already used" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resend confirmation email" })).toBeVisible();
});

test("expired homepage redirects and callback errors explain how to recover", async ({ page }) => {
  await page.goto("/#error=access_denied&error_code=otp_expired&error_description=private-detail");
  await expect(page).toHaveURL(/\/login\?callback=expired$/);
  await expect(page.getByRole("alert").filter({ hasText: "confirmation link has expired" })).toBeVisible();
  await page.goto("/auth/callback?error=access_denied&error_code=otp_expired&next=/reset-password");
  await expect(page).toHaveURL(/\/forgot-password\?callback=expired$/);
  await expect(page.getByRole("alert").filter({ hasText: "password reset link has expired" })).toBeVisible();
  await page.goto("/auth/callback?code=fixture-signup-code");
  await expect(page.getByRole("alert").filter({ hasText: "browser that requested it" })).toBeVisible();
});

test("a password reset token hash verifies in a fresh browser", async ({ page }) => {
  await page.goto("/reset-password");
  await page.getByLabel("Password", { exact: true }).fill("new-example-password");
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Open a valid password reset link first" })).toBeVisible();

  await page.goto("/auth/callback?type=recovery&token_hash=fixture_recovery_" + randomUUID());
  await page.getByRole("button", { name: "Continue to password reset" }).click();
  await expect(page).toHaveURL(/\/reset-password$/);
  await page.getByLabel("Password", { exact: true }).fill("new-example-password");
  await page.getByRole("button", { name: "Update password" }).click();
  await expect(page).toHaveURL(/\/login\?callback=password-updated/);
});
