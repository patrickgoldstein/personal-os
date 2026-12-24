import { ensureLearningFixture } from './learningFixture';
import { test, expect } from "@playwright/test";

test("resources capture, categories, triage, snapshot drawer, promote, bookmarklet prefill, and responsive layout", async ({
  page, request,
}) => {
  await ensureLearningFixture(request);
  await page.setViewportSize({ width: 1366, height: 860 });

  // Stub /api/resources/unfurl so E2E is fast and deterministic offline
  await page.route("**/api/resources/unfurl", async (route) => {
    const body = route.request().postDataJSON() as { url?: string };
    const url = body?.url || "";
    if (url.includes("x.com/karpathy")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          source_type: "x",
          domain: "x.com",
          author: "Andrej Karpathy (@karpathy)",
          title: "@karpathy: Tokenization is the root of many subtle LLM bugs",
          description: "Tokenization is the root of many subtle LLM bugs.",
          snapshot_text: "Tokenization is the root of many subtle LLM bugs.\nInspect byte-level BPE merges.",
          thumbnail_url: "",
          unfurl_status: "ok",
          warning: "",
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        source_type: "article",
        domain: "example.com",
        author: "A. Researcher",
        title: "Systems Design Handbook",
        description: "Practical notes on reliable distributed storage.",
        snapshot_text: "Practical notes on reliable distributed storage.",
        thumbnail_url: "",
        unfurl_status: "ok",
        warning: "",
      }),
    });
  });

  await page.goto("/");

  // Verify PWA manifest link, iOS meta tags, and live manifest + icon assets (zero broken links)
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute(
    "href",
    "/manifest.webmanifest",
  );
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    "/icons/apple-touch-icon.png",
  );
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute(
    "content",
    "yes",
  );
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
    "content",
    "Personal OS",
  );
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#F7F4EE");
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    "content",
    /viewport-fit=cover/,
  );

  const manifestResp = await page.request.get("/manifest.webmanifest");
  expect(manifestResp.status()).toBe(200);
  const manifestJson = await manifestResp.json();
  expect(manifestJson.name).toBe("Personal OS");
  expect(manifestJson.display).toBe("standalone");
  expect(manifestJson.background_color).toBe("#F7F4EE");
  expect(manifestJson.theme_color).toBe("#F7F4EE");
  for (const icon of manifestJson.icons || []) {
    const iconResp = await page.request.get(icon.src);
    expect(iconResp.status(), `Icon ${icon.src} should be served cleanly`).toBe(200);
  }

  // Verify top-level Resources tab fits cleanly on 1280px and 1366px without horizontal overflow
  await expect(page.getByRole("button", { name: "Library", exact: true })).toBeVisible();
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth),
  ).resolves.toBeLessThanOrEqual(1366);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth),
  ).resolves.toBeLessThanOrEqual(1280);

  // Navigate to Library -> Resources view
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("tab", { name: "Resources", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Resources", exact: true })).toBeVisible();
  await expect(page.getByTestId("resources-inbox-badge")).toContainText("Inbox clear");

  // Quick-paste capture of an X.com post with automatic unfurl
  const captureForm = page.getByRole("form", { name: "Quick capture resource" });
  const urlInput = captureForm.getByLabel("Resource URL");
  await urlInput.fill("https://x.com/karpathy/status/189999999999");
  await expect(captureForm.getByLabel("Title", { exact: true })).toHaveValue(
    "@karpathy: Tokenization is the root of many subtle LLM bugs",
  );
  await expect(captureForm.getByLabel("Author / @handle")).toHaveValue("Andrej Karpathy (@karpathy)");
  await captureForm.getByLabel("Category", { exact: true }).selectOption({ label: "AI & Engineering" });
  await captureForm.getByLabel("Tags (comma-separated)").fill("llm, bpe");
  await captureForm.getByLabel("Why I saved this").fill("Great checklist for tokenizer edge cases.");
  await captureForm.getByRole("button", { name: "Save Resource" }).click();

  // Verify card appears in Inbox and badge updates
  await expect(page.getByTestId("resources-inbox-badge")).toContainText("1 in Inbox");
  await expect(
    page.getByRole("link", { name: /Tokenization is the root of many subtle LLM bugs/ }),
  ).toBeVisible();
  await expect(page.getByText("Great checklist for tokenizer edge cases.")).toBeVisible();
  await expect(page.getByText("#bpe")).toBeVisible();

  // Create a custom category via Manage Categories modal and filter by it
  await page.getByRole("button", { name: "Categories", exact: true }).click();
  const catDialog = page.getByRole("dialog", { name: "Manage Resource Categories" });
  await expect(catDialog).toBeVisible();
  await catDialog.getByLabel("New Category").fill("Distributed Systems");
  await catDialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(catDialog.getByText("Distributed Systems")).toBeVisible();
  await catDialog.getByRole("button", { name: "Done", exact: true }).click();
  await expect(catDialog).toBeHidden();

  await expect(page.getByRole("button", { name: /Distributed Systems/ })).toBeVisible();
  // Filter by empty custom category -> shows empty state; switch back to All Categories
  await page.getByRole("button", { name: /Distributed Systems/ }).click();
  await expect(page.getByText("No resources match these filters")).toBeVisible();
  await page.getByRole("button", { name: /All Categories/ }).click();
  await expect(
    page.getByRole("link", { name: /Tokenization is the root of many subtle LLM bugs/ }),
  ).toBeVisible();

  // Open Local Snapshot detail drawer, edit snapshot, and save changes
  await page.getByRole("button", { name: /Local Snapshot/ }).click();
  const drawer = page.getByRole("dialog", { name: /Resource details/ });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId("drawer-snapshot-reader")).toContainText(
    "Inspect byte-level BPE merges.",
  );
  await drawer.getByRole("button", { name: "Edit Snapshot" }).click();
  await drawer
    .getByLabel(/Local Snapshot/)
    .fill("Tokenization is the root of many subtle LLM bugs.\nSaved permanently in SQLite.");
  await drawer.getByRole("button", { name: "Save Changes" }).click();
  await expect(drawer.getByTestId("drawer-snapshot-reader")).toContainText(
    "Saved permanently in SQLite.",
  );
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();

  // Promote resource to Lab, Sparks, and Continuous Learning
  await page.getByRole("button", { name: "Promote", exact: true }).click();
  await page.getByRole("menuitem", { name: /Lab/ }).click();
  await expect(page.getByRole("button", { name: "In Lab" })).toBeVisible();

  await page.getByRole("button", { name: "Promote", exact: true }).click();
  await page.getByRole("menuitem", { name: /Sparks/ }).click();
  await expect(page.getByRole("button", { name: "In Sparks" })).toBeVisible();

  await page.getByRole("button", { name: "Promote", exact: true }).click();
  await page.getByRole("menuitem", { name: /Continuous Learning/ }).click();
  await page.getByRole("button", { name: "Add to Path" }).click();
  await expect(page.getByRole("button", { name: /Learning ·/ })).toBeVisible();

  // Triage: Inbox -> Reference -> Archived
  await page.getByRole("button", { name: "Save to Reference" }).click();
  await expect(page.getByTestId("resources-inbox-badge")).toContainText("Inbox clear");

  await page.getByRole("tab", { name: /Reference/ }).click();
  await expect(
    page.getByRole("link", { name: /Tokenization is the root of many subtle LLM bugs/ }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await page.getByRole("tab", { name: /Archived/ }).click();
  await expect(
    page.getByRole("link", { name: /Tokenization is the root of many subtle LLM bugs/ }),
  ).toBeVisible();

  // Global search (Cmd+K) finds the saved resource and opens its drawer
  await page.keyboard.press("Meta+k");
  await page.getByPlaceholder(/Search formulas/).fill("Saved permanently in SQLite");
  await page
    .locator('[role="option"][data-result-kind="resource"]')
    .filter({ hasText: "Tokenization" })
    .first()
    .click();
  await expect(page.getByRole("dialog", { name: /Resource details/ })).toBeVisible();
  await page.keyboard.press("Escape");

  // Browser Clipper modal displays Desktop Bookmarklet & iPhone PWA & Share Sheet tabs
  await page.route("**/api/mobile/setup-info", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        local_origin_hint: "http://127.0.0.1:3000",
        capture_endpoint: "/api/resources/quick-capture",
        tailscale_detected: true,
        tailscale_hostname: "demo-host.tail123.ts.net",
      }),
    });
  });

  await page.getByRole("button", { name: "Browser Clipper" }).click();
  const clipperDialog = page.getByRole("dialog", { name: "Browser Clipper Bookmarklet" });
  await expect(clipperDialog).toBeVisible();
  await expect(
    clipperDialog.getByRole("tab", { name: "Desktop Bookmarklet" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(clipperDialog.getByText("Save to Personal OS")).toBeVisible();
  await expect(clipperDialog.getByTestId("bookmarklet-code")).toContainText("?saveUrl=");

  // Switch to iPhone PWA & Share Sheet setup tab
  await clipperDialog.getByRole("tab", { name: "iPhone PWA & Share Sheet" }).click();
  await expect(
    clipperDialog.getByRole("tab", { name: "iPhone PWA & Share Sheet" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(clipperDialog.getByTestId("mobile-ios-setup-panel")).toBeVisible();
  await expect(clipperDialog.getByTestId("tailscale-serve-cmd")).toHaveText(
    "tailscale serve --bg http://127.0.0.1:3000",
  );
  await expect(clipperDialog.getByTestId("tailscale-https-url")).toHaveText(
    "https://demo-host.tail123.ts.net",
  );
  await expect(clipperDialog.getByTestId("shortcut-capture-url")).toHaveText(
    "https://demo-host.tail123.ts.net/api/resources/quick-capture",
  );
  await expect(clipperDialog.getByTestId("shortcut-json-body")).toContainText(
    '"url": "<Shortcut Input>"',
  );
  await expect(clipperDialog.getByText(/Add to Home Screen/)).toBeVisible();

  // Switch back to Desktop Bookmarklet tab and verify javascript: href stays attached
  await clipperDialog.getByRole("tab", { name: "Desktop Bookmarklet" }).click();
  await expect(clipperDialog.getByText("Save to Personal OS")).toHaveAttribute(
    "href",
    /^javascript:/,
  );
  await page.keyboard.press("Escape");
  await expect(clipperDialog).toBeHidden();
  await page.unroute("**/api/mobile/setup-info");

  // Bookmarklet ?saveUrl=...&saveTitle=...&saveQuote=... prefill flow + URL param cleanup
  const clippedUrl =
    "/?saveUrl=" +
    encodeURIComponent("https://example.com/systems-handbook") +
    "&saveTitle=" +
    encodeURIComponent("Clipped Systems Article") +
    "&saveQuote=" +
    encodeURIComponent("Keep snapshots local so links never rot.");
  await page.goto(clippedUrl);

  await expect(page.getByRole("heading", { name: "Resources", exact: true })).toBeVisible();
  await expect(captureForm.getByLabel("Resource URL")).toHaveValue(
    "https://example.com/systems-handbook",
  );
  await expect(captureForm.getByLabel("Title", { exact: true })).toHaveValue(
    "Clipped Systems Article",
  );
  await expect(captureForm.getByLabel("Local snapshot text")).toHaveValue(
    "Keep snapshots local so links never rot.",
  );
  // Query params stripped cleanly via history.replaceState
  await expect(page.evaluate(() => window.location.search)).resolves.toBe("");

  await captureForm.getByRole("button", { name: "Save Resource" }).click();
  await expect(page.getByRole("link", { name: /Clipped Systems Article/ })).toBeVisible();

  // Mobile layout sanity (390px) — zero horizontal overflow on Resources & iPhone setup modal
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("heading", { name: "Resources", exact: true })).toBeVisible();
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth),
  ).resolves.toBeLessThanOrEqual(390);

  await page.getByRole("button", { name: "Browser Clipper" }).click();
  const mobileDialog = page.getByRole("dialog", { name: "Browser Clipper Bookmarklet" });
  await mobileDialog.getByRole("tab", { name: "iPhone PWA & Share Sheet" }).click();
  await expect(mobileDialog.getByTestId("mobile-ios-setup-panel")).toBeVisible();
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth),
  ).resolves.toBeLessThanOrEqual(390);
  await mobileDialog.getByRole("button", { name: "Done" }).click();
  await expect(mobileDialog).toBeHidden();

  // Clean up promoted Spark, Lab item, and Learning task so shared E2E DB stays pristine for later specs
  const resList = await (await page.request.get("/api/resources")).json();
  for (const item of resList.items || []) {
    for (const promo of item.promoted_targets || []) {
      if (promo.target === "spark") {
        await page.request.delete(`/api/studio/highlights/${promo.target_id}`);
      } else if (promo.target === "lab") {
        await page.request.delete(`/api/studio/lab/${promo.target_id}`);
      } else if (promo.target === "learning") {
        await page.request.delete(`/api/learning/tasks/${promo.target_id}`);
      }
    }
    await page.request.delete(`/api/resources/${item.id}`);
  }
});
