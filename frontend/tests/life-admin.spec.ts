import { test, expect } from "@playwright/test";
test("Life Admin history, reminders and originals", async ({ page }) => {
  await page.goto("/");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const click = (name: string) => button(name).click();
  const dialog = page.getByRole("dialog");
  async function save(title: string, values: Record<string, string> = {}) {
    await dialog.getByLabel("Title").fill(title);
    for (const [field, value] of Object.entries(values))
      await dialog.getByLabel(field).fill(value);
    await click("Save");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".ledger")).toContainText(title);
  }
  await expect(button("Life")).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder(/Search formulas/).fill("Life Admin");
  await page
    .getByRole("option")
    .filter({ hasText: "Life Admin" })
    .first()
    .click();
  await click("Add property");
  await save("Elm", { Address: "12 Example Road" });
  await click("Log maintenance");
  await save("December Roof Work", { Date: "2026-12-01" });
  const sample = await page.context().newPage();
  await sample.setContent(
    '<h1>Example estimate</h1><h1 style="break-before:page">Second page</h1>',
  );
  const pdf = {
    name: "estimate.pdf",
    mimeType: "application/pdf",
    buffer: await sample.pdf(),
  };
  await sample.close();
  const upload = page.locator(".admin input[type=file]");
  await upload.setInputFiles([
    pdf,
    {
      name: "tile.png",
      mimeType: "image/png",
      buffer: await page.screenshot(),
    },
  ]);
  await expect(page.locator(".originals a")).toHaveCount(2);
  await page.reload();
  await expect(page.getByText("12 Example Road")).toBeVisible();
  await expect(page.locator(".originals a")).toHaveCount(2);
  await click("Preview tile");
  await expect(dialog.getByRole("img")).toBeVisible();
  await click("Zoom in");
  await expect(button("Fit width")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(button("Preview tile")).toBeFocused();
  await click("Preview estimate");
  await expect(dialog.getByRole("img")).toBeVisible();
  await expect(dialog).toContainText("Page 1 of 2");
  await click("Next page");
  await expect(dialog).toContainText("Page 2 of 2");
  await expect(dialog.getByRole("img")).toBeVisible();
  await click("Close preview");
  await upload.setInputFiles({
    name: "example.heic",
    mimeType: "image/heic",
    buffer: Buffer.from(
      "000000186674797068656963000000000000000000000000",
      "hex",
    ),
  });
  await expect(page.getByText("Download example.heic")).toBeVisible();
  await expect(button("Preview example")).toHaveCount(0);
  await upload.setInputFiles({
    ...pdf,
    name: "broken.pdf",
    buffer: Buffer.from("%PDF-1.4 truncated"),
  });
  await click("Preview broken");
  await expect(dialog.getByRole("status")).toContainText("Preview unavailable");
  await expect(dialog.getByText("Download broken.pdf")).toBeVisible();
  await click("Close preview");
  await expect(button("Preview broken")).toBeFocused();
  const event = button("December Roof Work");
  await event.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toContainText("2026-12-01");
  await dialog.getByRole("button", { name: "Preview tile" }).click();
  await expect(page.getByRole("img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    dialog.getByRole("button", { name: "Preview tile" }),
  ).toBeFocused();
  const notes = dialog.locator("li p");
  async function note(day: string, text: string, action = "Add entry") {
    await dialog.getByLabel("Activity date").fill(day);
    await dialog.getByLabel("Activity note").fill(text);
    await click(action);
    await expect(notes.filter({ hasText: text })).toHaveCount(1);
  }
  await note("2026-12-06", "Call");
  await note("2026-12-05", "Visit");
  await note("2026-12-06", "Invoice");
  await expect(notes).toHaveText(["Visit", "Call", "Invoice"]);
  await page.keyboard.press("Escape");
  await expect(event).toBeFocused();
  await page.reload();
  await page.setViewportSize({ width: 375, height: 700 });
  await event.click();
  await expect(notes).toHaveText(["Visit", "Call", "Invoice"]);
  expect(
    await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  await button("Edit entry").last().click();
  await note("2026-12-04", "Estimate", "Save entry");
  await expect(notes).toHaveText(["Estimate", "Visit", "Call"]);
  page.once("dialog", (d) => d.accept());
  await button("Delete entry").first().click();
  await expect(notes).toHaveText(["Visit", "Call"]);
  await click("Close");
  await expect(
    page.getByRole("button", { name: "Open timeline for December Roof Work" }),
  ).toContainText("2 updates");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByLabel("Life Admin overview")).toContainText(
    "2 timeline updates logged",
  );
  await click("Car");
  await click("Add vehicle");
  await save("Van", { Make: "Example" });
  await click("Log service");
  await save("Oil change", { Date: "2026-11-01", Mileage: "520" });
  await click("Oil change");
  await expect(dialog).toContainText("No activity yet");
  await note("2026-11-02", "Picked up van");
  await click("Close");
  await click("Add task");
  await save("Get vehicle inspected", { "Due date": "2099-12-31" });
  await click("Edit task");
  await save("Get vehicle inspected", { "Due date": "2020-01-02" });
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/workspace/reminders")),
    click("Today"),
  ]);
  const reminder = page.getByRole("button", {
    name: /Overdue.*2020-01-02.*Get vehicle inspected/,
  });
  await reminder.click();
  await expect(page.locator(".ledger")).toContainText("520 mi");
  await click("Complete");
  await expect(button("Reopen")).toBeEnabled();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/workspace/reminders")),
    click("Today"),
  ]);
  await expect(reminder).toHaveCount(0);
  await click("Life");
  await expect(page.getByRole("tab", { name: "Life Admin", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await click("Car");
  await expect(button("Reopen")).toBeVisible();
  await click("Reopen");
  await expect(button("Complete")).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await click("Taxes");
  await click("Add tax year");
  await save("2027 Taxes", { Year: "2027" });
  await upload.setInputFiles({ ...pdf, name: "sample-form.pdf" });
  page.once("dialog", (d) => d.accept("Employer statement"));
  await click("Edit label");
  await expect(page.getByText("Employer statement")).toBeVisible();
  await page.reload();
  await click("Taxes");
  await expect(page.getByText("Employer statement")).toBeVisible();
  await click("Preview Employer statement");
  await expect(dialog.getByRole("img")).toBeVisible();
  await expect(dialog.getByText("Download sample-form.pdf")).toBeVisible();
  await click("Close preview");
  const link = page.getByText("Download sample-form.pdf");
  const res = await page.request.get((await link.getAttribute("href"))!);
  expect(await res.body()).toEqual(pdf.buffer);
  expect(
    await page
      .locator(".admin")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBeTruthy();
  page.once("dialog", (d) => d.accept());
  await click("Delete file");
  await expect(link).toHaveCount(0);
});
