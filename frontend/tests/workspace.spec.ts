import { test, expect } from "@playwright/test";
import { openStudioView } from "./navHelper";

test("month keyboard, overflow and mobile agenda", async ({ page }) => {
  await page.goto("/");
  const launch = page.getByRole("button", { name: "View Calendar" });
  await launch.click();
  const dialog = page.locator("dialog.month");
  await expect(dialog.locator(".selected")).toContainText(
    "Architecture Review",
  );
  await expect(dialog.getByText("+2 more")).toBeVisible();
  const month = await dialog.locator("strong").innerText();
  await dialog.getByLabel("Next month").click();
  await expect(dialog.locator("strong")).not.toHaveText(month);
  await dialog.getByLabel("Previous month").click();
  await dialog.getByText("Today", { exact: true }).click();
  await page.keyboard.press("ArrowRight");
  await expect(dialog.locator(".selected")).toContainText("Mentor Coffee Chat");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.locator(".dates")).toBeHidden();
  await expect(dialog.locator(".selected")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(launch).toBeFocused();
});

test("reading bookshelf, bundled covers, sparks, promote to lab, and global search", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto("/");

  // Open Library -> Reading & Ideas
  await openStudioView(page, "Library", "Reading & Ideas");
  await expect(page.getByRole("heading", { name: "Reading & Ideas" })).toBeVisible();

  // Add a book with bundled cover artwork
  await page.getByRole("button", { name: "Add Book" }).click();
  const bookDialog = page.getByRole("dialog", { name: "Add Book" });
  await bookDialog.getByLabel("Title *").fill("Ignition!");
  await bookDialog.getByLabel("Author").fill("John D. Clark");
  await bookDialog.getByLabel("Pages").fill("232");
  await bookDialog.getByLabel("Core Thesis / Why Read").fill("Empirical hardware reality beats paper elegance.");
  await bookDialog.getByRole("button", { name: "Ignition!" }).click();
  await bookDialog.getByRole("button", { name: "Add to Shelf" }).click();

  // Verify bundled cover image loaded and quick +15p progress bump persists across reload
  const coverImg = page.locator('img[alt="Ignition!"]');
  await expect(coverImg).toBeVisible();
  await expect
    .poll(async () => coverImg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);

  await page.getByRole("button", { name: "Add 15 pages to Ignition!", exact: true }).click();
  await expect(page.getByText("p. 15 / 232 (6%)")).toBeVisible();

  // Keyboard accessibility: open Book Study Dossier drawer via Enter and close via Escape
  const bookCard = page.getByRole("button", { name: "Open Ignition! study dossier" });
  await bookCard.focus();
  await page.keyboard.press("Enter");
  const dossier = page.getByRole("dialog", { name: "Ignition! study dossier" });
  await expect(dossier).toBeVisible();
  await dossier.getByRole("button", { name: "Rate 5 out of 5" }).click();
  await dossier.getByLabel("Personal Takeaways").fill("Test hardware constraints early.");
  await page.waitForTimeout(600); // allow debounced autosave
  await page.keyboard.press("Escape");
  await expect(dossier).toBeHidden();

  await page.reload();
  await expect(page.getByText("p. 15 / 232 (6%)")).toBeVisible();

  // Global search (Meta+K) jumps straight into the book dossier
  await page.keyboard.press("Meta+k");
  await page.getByPlaceholder(/Search formulas/).fill("Ignition!");
  await page.getByRole("option").filter({ hasText: "Ignition!" }).first().click();
  await expect(page.getByRole("dialog", { name: "Ignition! study dossier" })).toBeVisible();
  await expect(page.getByLabel("Personal Takeaways")).toHaveValue("Test hardware constraints early.");
  await page.keyboard.press("Escape");

  // Capture a spark, review it on Daily Resurface, and promote to Lab
  await page.getByRole("button", { name: "Capture Spark" }).click();
  const sparkDialog = page.getByRole("dialog", { name: "Capture Spark or Quote" });
  await sparkDialog.getByLabel("Source Book (optional)").selectOption({ label: "Ignition!" });
  await sparkDialog.getByLabel("Theme").fill("Engineering");
  await sparkDialog.getByLabel("Page").fill("p. 67");
  await sparkDialog
    .getByLabel("Quote or Spark *")
    .fill("Theoretical elegance still has to survive real plumbing.");
  await sparkDialog.getByRole("button", { name: "Save Spark" }).click();

  await page.getByRole("tab", { name: /Sparks & Commonplace/ }).click();
  await expect(page.getByText(/Daily Resurface/)).toBeVisible();
  await page.getByRole("button", { name: "Mark Reviewed" }).click();
  await expect(page.getByText(/Reviewed 1x/)).toBeVisible();

  // Promote spark -> opens Lab focused on promoted item, then jump back to Source Spark
  await page.getByRole("button", { name: "Promote to Lab" }).first().click();
  await expect(page.getByRole("button", { name: "Back to Lab Dashboard" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Source Spark" })).toBeVisible();
  await page.getByRole("button", { name: "Source Spark" }).click();
  await expect(page.getByRole("heading", { name: "Reading & Ideas" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open in Lab" }).first()).toBeVisible();
});

test("lab decisions, scorecard, milestones, and today review reminder", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  await openStudioView(page, "Strategy", "Lab");
  await expect(page.getByRole("heading", { name: "Lab", exact: true })).toBeVisible();

  // Create a Decision with two options, an overdue decision review date, and a milestone
  await page.getByRole("button", { name: "New Lab Entry" }).click();
  const labDialog = page.getByRole("dialog", { name: "New Lab Entry" });
  await labDialog.getByRole("button", { name: "Decision", exact: true }).click();
  await labDialog.getByLabel("Title *").fill("Spring Graduate Track");
  await labDialog.getByLabel("Domain").fill("Graduate School");
  await labDialog.getByLabel("Summary").fill("Compare autonomy vs. pure ML coursework.");
  await labDialog.getByLabel("Option A").fill("Robotics & Autonomy");
  await labDialog.getByLabel("Option B").fill("Artificial Intelligence");
  await labDialog.getByLabel("Decision Date").fill("2020-01-01");
  await labDialog.getByLabel("Review Reminder").selectOption("30");
  await labDialog.getByLabel("First Milestone (optional)").fill("Confirm syllabus");
  await labDialog.getByRole("button", { name: "Create Decision" }).click();

  // Focused studio view: add strength, use Quick Scorecard, commit path
  await expect(page.getByRole("button", { name: "Back to Lab Dashboard" })).toBeVisible();
  await page.getByLabel("Add strength for Robotics & Autonomy").fill("Hard-to-self-study controls");
  await page.getByLabel("Add strength for Robotics & Autonomy").press("Enter");
  await expect(page.getByText("+ Hard-to-self-study controls")).toBeVisible();

  await page.getByRole("button", { name: "Quick Scorecard (1–5)" }).click();
  await page.getByLabel("New comparison factor").fill("Long-Term Rigor");
  await page.getByRole("button", { name: "Add Factor" }).click();
  await page.getByRole("button", { name: "Score Robotics & Autonomy 5 on Long-Term Rigor" }).click();
  await expect(page.getByText("100%")).toBeVisible();

  await page.getByRole("button", { name: "Choose This Path" }).first().click();
  await expect(page.getByRole("button", { name: "Committed Path" })).toBeVisible();

  // Back to dashboard: verify Upcoming Milestones & Recently Committed
  await page.getByRole("button", { name: "Back to Lab Dashboard" }).click();
  await expect(page.getByText("Confirm syllabus").first()).toBeVisible();
  await expect(page.getByText("Chose Robotics & Autonomy")).toBeVisible();

  // Verify Today shows Decision Journal review reminder and clicking opens the decision
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await page.getByText(/Review decision .*Spring Graduate Track/).click();
  await expect(page.getByLabel("Entry title")).toHaveValue("Spring Graduate Track");

  // Completing review notes clears the Today reminder
  await page.getByLabel("Review notes (completes the Today follow-up reminder)").fill("Great fit.");
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByText(/Review decision .*Spring Graduate Track/)).toBeHidden();
});

test("people crm, recurring tasks, 2-week calendar, today reminders, and mobile layout", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");

  await openStudioView(page, "Life", "People");
  await expect(page.getByRole("heading", { name: "People", exact: true })).toBeVisible();

  // Add a person with overdue catch-up and today's birthday (MM-DD)
  const todayMmDd = await page.evaluate(() => {
    const now = new Date();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${m}-${d}`;
  });
  await page.getByRole("button", { name: "Add Person" }).click();
  const personDialog = page.getByRole("dialog", { name: "Add Person" });
  await personDialog.getByLabel("Full Name *").fill("Example Mentor");
  await personDialog.getByLabel("Circle").selectOption("mentors");
  await personDialog.getByLabel("Role / Relationship").fill("Autonomy Lead");
  await personDialog.getByLabel("Cadence (days)").fill("30");
  await personDialog.getByLabel("Last Contacted").fill("2020-02-01");
  await personDialog.getByLabel("Birthday (MM-DD)").fill(todayMmDd);
  await personDialog.getByRole("button", { name: "Save Person" }).click();

  await expect(page.getByRole("heading", { name: "Example Mentor" })).toBeVisible();

  // Add remembered detail & gift idea and cycle gift status
  await page.getByLabel("Add a detail to remember").fill("Loves Ethiopian espresso");
  await page.getByLabel("Add a detail to remember").press("Enter");
  await expect(page.getByText("Loves Ethiopian espresso")).toBeVisible();

  await page.getByLabel("Gift idea").fill("Hardcover notebook");
  await page.getByLabel("Gift occasion").fill("Birthday");
  await page.getByLabel("Gift occasion").press("Enter");
  const giftStatusBtn = page.getByRole("button", { name: "idea", exact: true });
  await expect(giftStatusBtn).toBeVisible();
  await giftStatusBtn.click();
  await expect(page.getByRole("button", { name: "bought", exact: true })).toBeVisible();

  // Attach a yearly birthday-anchored task
  await page.getByRole("button", { name: "Attach Task" }).click();
  const taskDialog = page.getByRole("dialog", { name: "Attach Task to Person" });
  await taskDialog.getByRole("button", { name: "Call on/before birthday" }).click();
  await taskDialog.getByRole("button", { name: "Attach Task" }).click();
  await expect(page.getByText(/Call Example on or before their birthday/).first()).toBeVisible();

  // Open 2-Week Calendar modal, verify agenda & Escape close
  await page.getByRole("button", { name: "Open 2-Week Calendar →" }).click();
  const calDialog = page.getByRole("dialog", { name: "People 2-Week Calendar" });
  await expect(calDialog).toBeVisible();
  await expect(calDialog.getByText(/Example Mentor's Birthday/).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(calDialog).toBeHidden();

  // Check Today reminders surface Birthday today, Time to catch up, and Person task
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByText(/Birthday today .*Example Mentor/)).toBeVisible();
  await page.getByText(/Time to catch up .*Example Mentor/).click();

  // Mobile viewport check (390px) — zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { name: "Example Mentor" })).toBeVisible();
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth),
  ).resolves.toBeLessThanOrEqual(390);

  // Log catch-up interaction -> updates dossier & clears catch-up reminder
  await page.getByRole("button", { name: "Log Catch-up" }).click();
  const tpDialog = page.getByRole("dialog", { name: "Log Catch-up" });
  await tpDialog.getByLabel("What did you talk about? *").fill("Caught up over tea and reviewed syllabus.");
  await tpDialog.getByLabel("Ask About Next (updates dossier)").fill("Ask how the spring demo went.");
  await tpDialog.getByRole("button", { name: "Save Catch-up" }).click();
  await expect(page.getByText("Caught up over tea and reviewed syllabus.")).toBeVisible();

  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page.getByText(/Time to catch up .*Example Mentor/)).toBeHidden();
  await expect(page.getByText(/Birthday today .*Example Mentor/)).toBeVisible();

  // Check mobile overflow on Reading & Ideas and Lab too
  await openStudioView(page, "Library", "Reading & Ideas");
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth),
  ).resolves.toBeLessThanOrEqual(390);

  await openStudioView(page, "Strategy", "Lab");
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth),
  ).resolves.toBeLessThanOrEqual(390);
});
