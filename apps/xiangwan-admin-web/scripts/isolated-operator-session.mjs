// Browser fixtures only: every API is intercepted by the calling regression.
// Use an actual Secure cookie so the production CSRF/owner checks remain active.
export const isolatedOperatorID = "99999999-9999-4999-8999-999999999999";
export const isolatedCSRF = "isolated-admin-csrf";
export async function chooseActivityOption(page, field, option) {
  await page.getByRole("combobox", { name: field, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

export async function newIsolatedOperatorContext(browser, origin, options = {}) {
  const context = await browser.newContext(options);
  await context.addCookies([
    {
      name: "__Host-xiangwan_admin_csrf",
      value: isolatedCSRF,
      url: origin.replace(/^http:/, "https:") + "/",
      secure: true,
      sameSite: "Lax",
    },
  ]);
  return context;
}
