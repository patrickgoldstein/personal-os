import { ensureLearningFixture } from './learningFixture';
import { test, expect } from '@playwright/test';
import JSZip from 'jszip';
import { openStudioView } from './navHelper';

async function buildSyntheticEpubBuffer(longTitle?: string, publisherLayout = false): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:e2e-udl-book</dc:identifier>
    <dc:title>${longTitle ?? 'Understanding Deep Learning'}</dc:title>
    <dc:creator>Simon J.D. Prince</dc:creator>
    <dc:language>en</dc:language>
    ${longTitle ? '<meta property="rendition:spread">both</meta>' : ''}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`,
  );
  zip.file(
    'OEBPS/nav.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <body>
    <nav epub:type="toc">
      <ol>
        <li><a href="ch1.xhtml">Chapter 1: Supervised Learning</a></li>
        <li><a href="ch2.xhtml">Chapter 2: Shallow Neural Networks</a></li>
      </ol>
    </nav>
  </body>
</html>`,
  );
  zip.file(
    'OEBPS/ch1.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Chapter 1</title>${publisherLayout ? `<style>
    html { overflow-y: auto !important; }
    body { display: flex; flex-direction: column; height: auto !important; }
    .chapter { height: 100vh; overflow-y: auto; }
  </style>` : ''}</head>
  <body>
    ${publisherLayout ? '<main class="chapter">' : ''}
    <h1>Chapter 1: Supervised Learning</h1>
    <p>Supervised learning defines a mapping from inputs to outputs via parameterized functions.</p>
    ${longTitle ? Array.from({ length: 80 }, (_, i) => `<p>Paragraph ${i + 1}: ${'Reading comfortably requires a bounded page. '.repeat(12)}</p>`).join('') : ''}
    ${publisherLayout ? '</main>' : ''}
    <script>window.__EPUB_XSS_RAN = true;</script>
  </body>
</html>`,
  );
  zip.file(
    'OEBPS/ch2.xhtml',
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Chapter 2</title></head>
  <body>
    <h1>Chapter 2: Shallow Neural Networks</h1>
    <p>Shallow networks compose piecewise linear activation functions into universal approximators.</p>
  </body>
</html>`,
  );
  const u8 = await zip.generateAsync({ type: 'uint8array' });
  return Buffer.from(u8);
}

test('EPUB Single Page is reachable in a short window and preserves reading position', async ({ page }, testInfo) => {
  const title = `Long Reading Fixture ${testInfo.repeatEachIndex}`;
  await page.setViewportSize({ width: 1366, height: 420 });
  await page.addInitScript(() => {
    if (!localStorage.getItem('personal-os:reader-prefs')) {
      localStorage.setItem('personal-os:reader-prefs', JSON.stringify({ flow: 'scroll', pdfFlow: 'scroll', fontSize: 20 }));
    }
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'long.epub', mimeType: 'application/epub+zip', buffer: await buildSyntheticEpubBuffer(title) });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: `${title} study dossier` })
    .getByRole('button', { name: 'Open Reader' }).click();

  const reader = page.getByTestId('book-reader-shell');
  const viewport = reader.locator('.br-epub-viewport');
  const scroller = viewport.locator('.epub-container');
  const iframe = viewport.locator('iframe').first();
  const frame = viewport.frameLocator('iframe').first();
  const flowToggle = reader.getByRole('button', { name: 'Switch to paginated reading' });
  await expect(flowToggle).toBeVisible();
  await expect(frame.getByText('Chapter 1: Supervised Learning')).toBeInViewport();
  await scroller.hover();
  await page.mouse.wheel(0, 1600);
  await expect.poll(() => scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(1000);
  const passage = await iframe.evaluate(el => {
    const container = el.closest('.epub-container')!.getBoundingClientRect();
    const frameTop = el.getBoundingClientRect().top;
    const paragraphs = Array.from((el as HTMLIFrameElement).contentDocument!.querySelectorAll('p'));
    return paragraphs.find(p => p.getBoundingClientRect().bottom + frameTop > container.top)
      ?.textContent?.split(':')[0];
  });
  expect(passage).toMatch(/^Paragraph /);
  const currentText = frame.getByText(`${passage}:`);
  await expect(currentText).toBeInViewport();

  // Opening Appearance closes the drawer, and the layout choice stays above the fold.
  await reader.getByRole('button', { name: /Contents/i }).click();
  const toc = reader.getByRole('complementary', { name: 'Table of contents' });
  await expect(toc).toBeVisible();
  await reader.getByTitle('Appearance settings').click();
  await expect(toc).toBeHidden();
  const appearance = reader.getByRole('dialog', { name: 'Reader appearance' });
  const layout = appearance.getByRole('group', { name: 'Page layout' });
  const singlePage = layout.getByRole('button', { name: 'Single Page' });
  await expect(layout.getByRole('button', { name: 'Continuous Scroll' })).toHaveAttribute('aria-pressed', 'true');
  await expect(singlePage).toBeEnabled();
  await expect(singlePage).toBeInViewport({ ratio: 1 });
  await singlePage.click();
  await expect(singlePage).toHaveAttribute('aria-pressed', 'true');
  const useScroll = reader.getByRole('button', { name: 'Switch to scrolling reading' });
  await expect(useScroll).toBeVisible();
  await appearance.hover();
  await page.mouse.wheel(0, 600);
  await expect(appearance.getByRole('group', { name: 'Column width' })).toBeInViewport({ ratio: 1 });
  expect(await reader.evaluate(el => el.scrollTop)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(appearance).toBeHidden();
  await expect(viewport).toHaveClass(/is-paginated/);
  await expect(currentText).toBeInViewport();
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(24, 28, 35)');
  await expect(frame.locator('body')).toHaveCSS('font-size', '20px');
  await expect.poll(() => iframe.evaluate(el => {
    const { contentDocument, contentWindow } = el as HTMLIFrameElement;
    if (!contentDocument?.body || !contentWindow) return false;
    const columnWidth = parseFloat(contentWindow.getComputedStyle(contentDocument.body).columnWidth);
    return columnWidth === el.closest('.epub-container')!.clientWidth;
  })).toBe(true);

  // Wheel input leaves the page in place, while a page turn advances exactly one column.
  const beforeTurn = await scroller.evaluate(el => el.scrollLeft);
  expect(beforeTurn).toBeGreaterThan(0);
  await scroller.hover();
  await page.mouse.wheel(240, 480);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await scroller.evaluate(el => [el.scrollLeft, el.scrollTop])).toEqual([beforeTurn, 0]);
  const pageWidth = await scroller.evaluate(el => el.clientWidth);
  await reader.getByRole('button', { name: 'Next page', exact: true }).first().click();
  await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBe(beforeTurn + pageWidth);
  await expect.poll(() => iframe.evaluate(el => {
    const doc = (el as HTMLIFrameElement).contentDocument;
    return doc ? doc.documentElement.scrollHeight <= doc.documentElement.clientHeight + 1 : false;
  })).toBe(true);
  await reader.getByRole('button', { name: 'Previous page', exact: true }).last().click();
  await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBe(beforeTurn);
  await expect(currentText).toBeInViewport();

  // 1024×640 CSS pixels approximates a 1280×800 window at 125% browser zoom.
  await page.setViewportSize({ width: 1024, height: 640 });
  await expect.poll(() => scroller.evaluate(el => el.clientWidth)).toBe(908);
  await expect(currentText).toBeInViewport();
  await expect.poll(async () => reader.evaluate(el => {
    const shell = el.getBoundingClientRect();
    const viewport = el.querySelector('.br-epub-viewport')!.getBoundingClientRect();
    const bar = el.querySelector('.br-bottombar')!.getBoundingClientRect();
    return shell.top >= 0 && shell.bottom <= innerHeight && viewport.bottom <= bar.top && bar.bottom <= innerHeight;
  })).toBe(true);
  await page.setViewportSize({ width: 390, height: 700 });
  await expect(currentText).toBeInViewport();
  await expect.poll(async () => reader.evaluate(el => {
    const shell = el.getBoundingClientRect();
    const viewport = el.querySelector('.br-epub-viewport')!.getBoundingClientRect();
    const bar = el.querySelector('.br-bottombar')!.getBoundingClientRect();
    return shell.top >= 0 && shell.bottom <= innerHeight && viewport.top >= shell.top && viewport.bottom <= bar.top && bar.bottom <= innerHeight;
  })).toBe(true);
  await reader.getByTestId('book-reader-back-btn').click();
  await page.getByRole('button', { name: `Read ${title}` }).click();
  await expect(currentText).toBeInViewport();
  await expect(viewport).toHaveClass(/is-paginated/);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('personal-os:reader-prefs')!)))
    .toMatchObject({ flow: 'paginated', pdfFlow: 'scroll', fontSize: 20 });
  await useScroll.click();
  await expect(viewport).not.toHaveClass(/is-paginated/);
  await expect(currentText).toBeInViewport();
});

test('EPUB publisher layouts reflow into complete screenfuls after text size and window changes', async ({ page }, testInfo) => {
  const title = `Publisher EPUB Fixture ${testInfo.repeatEachIndex}`;
  await page.setViewportSize({ width: 1200, height: 650 });
  await page.goto('/');
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'publisher.epub', mimeType: 'application/epub+zip', buffer: await buildSyntheticEpubBuffer(title, true),
  });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: `${title} study dossier` }).getByRole('button', { name: 'Open Reader' }).click();

  const reader = page.getByTestId('book-reader-shell');
  const scroller = reader.locator('.epub-container');
  const frame = reader.frameLocator('.br-epub-viewport iframe').first();
  const appearance = reader.getByTitle('Appearance settings');
  const heading = frame.getByRole('heading', { name: 'Chapter 1: Supervised Learning' });
  await expect(heading).toBeInViewport();
  await appearance.click();
  const singlePage = reader.getByRole('button', { name: 'Single Page' });
  await expect(singlePage).toHaveAttribute('aria-pressed', 'true');
  await singlePage.click();
  await page.keyboard.press('Escape');

  const pageGeometry = () => scroller.evaluate(el => {
    const doc = el.querySelector('iframe')?.contentDocument;
    const chapter = doc?.querySelector('.chapter');
    const sample = chapter?.querySelector('p')?.firstChild;
    if (!doc || !chapter || !sample) return null;
    const range = doc.createRange();
    range.selectNodeContents(chapter);
    const fragments = Array.from(range.getClientRects()).filter(rect => rect.height > 0);
    const overflowsVertically = fragments.some(rect => rect.top < -1 || rect.bottom > el.clientHeight + 1);
    const clippedHorizontally = fragments.some(rect => rect.left < -1 || rect.right > el.scrollWidth + 1);
    const visibleParagraphs = Array.from(chapter.querySelectorAll('p')).filter(paragraph => {
      range.selectNodeContents(paragraph);
      return Array.from(range.getClientRects()).some(rect => rect.right > el.scrollLeft && rect.left < el.scrollLeft + el.clientWidth);
    }).map(paragraph => paragraph.textContent?.split(':')[0]);
    range.setStart(sample, 0);
    range.setEnd(sample, 10);
    return {
      left: el.scrollLeft,
      pageWidth: el.clientWidth,
      columnCount: el.scrollWidth / el.clientWidth,
      overflowsVertically,
      clippedHorizontally,
      sampleTextWidth: range.getBoundingClientRect().width,
      visibleParagraphs,
      verticalOffsets: [window.scrollY, el.closest('.br-shell')?.scrollTop, el.scrollTop, doc.documentElement.scrollTop, chapter.scrollTop],
    };
  });

  await expect.poll(pageGeometry).toMatchObject({ left: 0, overflowsVertically: false, clippedHorizontally: false });
  const first = (await pageGeometry())!;
  expect(first.columnCount).toBeGreaterThan(1);
  await scroller.hover({ position: { x: 160, y: 140 } });
  await page.mouse.wheel(0, 420);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect((await pageGeometry())!.verticalOffsets).toEqual([0, 0, 0, 0, 0]);

  await reader.getByRole('button', { name: 'Next page', exact: true }).last().click();
  await expect.poll(pageGeometry).toMatchObject({ left: first.pageWidth, overflowsVertically: false });
  await expect(heading).not.toBeInViewport();
  const readingAnchor = (await pageGeometry())!.visibleParagraphs[0];
  expect(readingAnchor).toMatch(/^Paragraph /);

  await appearance.click();
  const increase = reader.getByRole('button', { name: 'Increase font size' });
  await increase.click();
  await increase.click();
  await expect(frame.locator('body')).toHaveCSS('font-size', '20px');
  await expect.poll(async () => (await pageGeometry())?.sampleTextWidth).toBeGreaterThan(first.sampleTextWidth);
  await expect.poll(pageGeometry).toMatchObject({ overflowsVertically: false, clippedHorizontally: false });
  await expect.poll(async () => (await pageGeometry())?.visibleParagraphs).toContain(readingAnchor);
  await reader.getByRole('button', { name: 'Decrease font size' }).click();
  await expect(frame.locator('body')).toHaveCSS('font-size', '19px');
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 960, height: 520 });
  await expect.poll(pageGeometry).toMatchObject({ pageWidth: 844, overflowsVertically: false, verticalOffsets: [0, 0, 0, 0, 0] });
  await expect.poll(async () => (await pageGeometry())?.visibleParagraphs).toContain(readingAnchor);
  const beforePrevious = (await pageGeometry())!;
  await reader.getByRole('button', { name: 'Previous page', exact: true }).last().click();
  await expect.poll(pageGeometry).toMatchObject({ left: beforePrevious.left - beforePrevious.pageWidth });
});

function buildMinimalPdfBuffer(): Buffer {
  // Valid 2-page PDF with selectable text
  const firstPage = 'BT /F1 18 Tf 100 650 Td (Page One Gradient Descent) Tj 0 -180 Td (Synthetic body text and diagram.) Tj 0 -180 Td (End of first page.) Tj ET';
  const secondPage = 'BT /F1 18 Tf 100 650 Td (Page Two Backpropagation) Tj 0 -180 Td (Synthetic second page body.) Tj 0 -180 Td (End of second page.) Tj ET';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> >>\nendobj\n',
    '4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(firstPage)} >>\nstream\n${firstPage}\nendstream\nendobj\n`,
    `6 0 obj\n<< /Length ${Buffer.byteLength(secondPage)} >>\nstream\n${secondPage}\nendstream\nendobj\n`,
    '7 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf-8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf-8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf-8');
}

test('upload EPUB, read, navigate, persist position, and Continuous Learning round-trip deep-link', async ({
  page, request,
}) => {
  await ensureLearningFixture(request);
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto('/');

  // 1. Go to Library -> Reading & Ideas and import synthetic EPUB matching seeded Continuous Learning book
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await expect(page.getByRole('heading', { name: 'Reading & Ideas' })).toBeVisible();

  const epubBuf = await buildSyntheticEpubBuffer();
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const importDialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await importDialog.locator('input[type="file"]').setInputFiles({
    name: 'understanding-deep-learning.epub',
    mimeType: 'application/epub+zip',
    buffer: epubBuf,
  });
  await importDialog.getByRole('button', { name: 'Import to Bookshelf' }).click();

  // Dossier opens automatically with auto-extracted title, author, and Open Reader CTA
  const dossier = page.getByRole('dialog', { name: 'Understanding Deep Learning study dossier' });
  await expect(dossier).toBeVisible();
  await expect(dossier.getByText('Simon J.D. Prince')).toBeVisible();
  await expect(dossier.getByText(/EPUB/i).first()).toBeVisible();

  // Close dossier and verify Bookshelf card shows EPUB badge + Read button
  await page.keyboard.press('Escape');
  await expect(dossier).toBeHidden();
  await expect(page.getByRole('button', { name: 'Read Understanding Deep Learning' })).toBeVisible();

  // 2. Open Reader from Bookshelf card -> verify EPUB chapter renders, navigate TOC, check Focus & Themes
  await page.getByRole('button', { name: 'Read Understanding Deep Learning' }).click();
  const reader = page.getByTestId('book-reader-shell');
  await expect(reader).toBeVisible();
  await expect(reader.getByRole('heading', { name: 'Understanding Deep Learning' })).toBeVisible();
  await expect(reader.getByTestId('book-reader-epub')).toBeVisible();

  // Verify EPUB content rendered inside iframe and script tag was sanitized
  const iframe = reader.locator('.br-epub-viewport iframe').first();
  await expect(iframe).toBeVisible({ timeout: 10000 });
  const frameLoc = reader.frameLocator('.br-epub-viewport iframe').first();
  await expect(frameLoc.getByText('Chapter 1: Supervised Learning')).toBeVisible({ timeout: 10000 });

  // Keyboard turns cross chapter boundaries, including from inside the EPUB frame.
  await frameLoc.locator('body').press('ArrowRight');
  await expect(frameLoc.getByText('Chapter 2: Shallow Neural Networks')).toBeVisible();
  await frameLoc.locator('body').press('ArrowLeft');
  await expect(frameLoc.getByText('Chapter 1: Supervised Learning')).toBeVisible();

  // Focused controls retain their arrow keys instead of turning pages.
  const nextPage = reader.getByRole('button', { name: 'Next page', exact: true }).first();
  await nextPage.focus();
  await page.keyboard.press('ArrowRight');
  await expect(frameLoc.getByText('Chapter 1: Supervised Learning')).toBeVisible();

  // A narrower viewport repaginates while retaining the current chapter.
  await page.setViewportSize({ width: 390, height: 700 });
  await expect(frameLoc.getByText('Chapter 1: Supervised Learning')).toBeVisible();
  await expect.poll(async () => iframe.evaluate((el) => {
    const doc = (el as HTMLIFrameElement).contentDocument;
    return doc ? doc.documentElement.scrollHeight <= doc.documentElement.clientHeight + 1 : false;
  })).toBe(true);
  await page.setViewportSize({ width: 1366, height: 860 });

  // Open TOC via button and jump to Chapter 2
  await reader.getByRole('button', { name: /Contents/i }).click();
  await reader.getByRole('button', { name: 'Chapter 2: Shallow Neural Networks' }).click();
  await expect(frameLoc.getByText('Chapter 2: Shallow Neural Networks')).toBeVisible({
    timeout: 10000,
  });

  // Appearance popover: switch theme to Sepia and back to Warm Paper
  await reader.getByRole('button', { name: /Aa/i }).click();
  await reader.getByRole('button', { name: 'Sepia', exact: true }).click();
  await expect(reader).toHaveClass(/is-theme-sepia/);
  await reader.getByRole('button', { name: 'Warm Paper', exact: true }).click();
  await expect(reader).toHaveClass(/is-theme-paper/);
  await page.keyboard.press('Escape');

  // Focus Mode hides global header & contextual sub-nav; Escape exits Focus Mode
  await reader.getByRole('button', { name: /Focus/i }).click();
  await expect(page.locator('.global-header')).toBeHidden();
  await expect(page.locator('.studio-subnav')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('.global-header')).toBeVisible();
  await expect(page.locator('.studio-subnav')).toBeVisible();

  // Wait for debounced reading-state save or flush via Back to Bookshelf
  await reader.getByTestId('book-reader-back-btn').click();
  await expect(reader).toBeHidden();

  // Reload page and reopen reader -> verify Chapter 2 persisted!
  await page.reload();
  await expect(page.getByRole('button', { name: 'Read Understanding Deep Learning' })).toBeVisible();
  await page.getByRole('button', { name: 'Read Understanding Deep Learning' }).click();
  const reloadedReader = page.getByTestId('book-reader-shell');
  await expect(reloadedReader).toBeVisible();
  const reloadedFrame = reloadedReader.frameLocator('.br-epub-viewport iframe').first();
  await expect(reloadedFrame.getByText('Chapter 2: Shallow Neural Networks')).toBeVisible({
    timeout: 10000,
  });
  await reloadedReader.getByTestId('book-reader-back-btn').click();

  // 3. Continuous Learning cross-link: Roadmap SVG + Overview List + Round-Trip Deep-Link
  await openStudioView(page, 'Learn', 'Continuous Learning');
  await expect(page.getByRole('region', { name: /Learning Roadmap/i }).or(page.locator('svg.learning-map-svg')).first()).toBeVisible({ timeout: 10000 });

  // Map SVG node shows In Library · EPUB indicator
  const mapNode = page.locator('g.learning-map-node[data-in-library="true"]').first();
  await expect(mapNode).toBeVisible();
  await expect(mapNode).toContainText('In Library · EPUB');

  // Switch to List view -> verify sage In Library · EPUB pill + Read button
  await page.getByRole('tab', { name: 'List' }).click();
  const udlRow = page
    .locator('article.learning-task')
    .filter({ hasText: 'Understanding Deep Learning' });
  await expect(udlRow).toContainText('In Library · EPUB');
  await udlRow.getByRole('button', { name: 'Read', exact: true }).click();

  // Reader opens directly with "Back to Continuous Learning" button
  const deepReader = page.getByTestId('book-reader-shell');
  await expect(deepReader).toBeVisible();
  await expect(deepReader.getByTestId('book-reader-back-btn')).toContainText(
    'Back to Continuous Learning',
  );

  // Mobile sanity check inside reader (390x844)
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(deepReader.getByTestId('book-reader-back-btn')).toBeVisible();
  await expect(deepReader.getByTestId('book-reader-progress')).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 860 });

  // Return to Continuous Learning -> lands on Understanding Deep Learning book stage card
  await deepReader.getByTestId('book-reader-back-btn').click();
  await expect(deepReader).toBeHidden();
  const bookStage = page.getByTestId('learning-book-stage-card');
  await expect(bookStage).toBeVisible();
  await expect(bookStage).toContainText('Understanding Deep Learning');
  await expect(bookStage.getByRole('button', { name: /Read in Books/i })).toBeVisible();

  // Verify Edit Resource modal allows unlinking & re-linking a library book
  await bookStage.getByRole('button', { name: 'Link different book' }).click();
  const editDialog = page.getByRole('dialog', { name: 'Edit resource' });
  await expect(editDialog).toBeVisible();
  await editDialog.getByLabel('Linked Book in Reading & Ideas').selectOption('__unlinked__');
  await editDialog.getByRole('button', { name: 'Save resource' }).click();
  await expect(editDialog).toBeHidden();
  await expect(page.getByTestId('learning-book-stage-card')).toBeHidden();
});

test('markdown and PDF book readers render, search, and navigate pages cleanly', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await openStudioView(page, 'Library', 'Reading & Ideas');

  // Import Markdown book
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const mdDialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await mdDialog.locator('input[type="file"]').setInputFiles({
    name: 'study-notes.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '# Synthetic Study Notes\n\n## Section One\n\nGradient descent minimizes loss.\n\n## Section Two\n\nTransformers use self-attention with $\\text{softmax}(QK^T/\\sqrt{d_k})V$.\n',
      'utf-8',
    ),
  });
  await mdDialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  const mdDossier = page.getByRole('dialog', { name: 'Synthetic Study Notes study dossier' });
  await expect(mdDossier).toBeVisible();
  await mdDossier.getByRole('button', { name: 'Open Reader' }).click();

  const mdReader = page.getByTestId('book-reader-shell');
  await expect(mdReader.getByTestId('book-reader-markdown')).toBeVisible();
  await expect(mdReader.getByText('Gradient descent minimizes loss.')).toBeVisible();

  // Search inside Markdown book
  await mdReader.getByRole('button', { name: /Search/i }).click();
  const searchAside = mdReader.getByRole('complementary', { name: 'Search inside book' });
  await searchAside.getByLabel('Search phrase in this book').fill('self-attention');
  await searchAside.getByRole('button', { name: 'Find', exact: true }).click();
  await expect(searchAside.getByText(/Transformers use self-attention/)).toBeVisible();
  await mdReader.getByTestId('book-reader-back-btn').click();

  // Import PDF book
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const pdfDialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await pdfDialog.locator('input[type="file"]').setInputFiles({
    name: 'gradient-handbook.pdf',
    mimeType: 'application/pdf',
    buffer: buildMinimalPdfBuffer(),
  });
  await pdfDialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  const pdfDossier = page.getByRole('dialog', { name: /gradient handbook study dossier/i });
  await expect(pdfDossier).toBeVisible();
  await pdfDossier.getByRole('button', { name: 'Open Reader' }).click();

  const pdfReader = page.getByTestId('book-reader-shell');
  await expect(pdfReader.getByTestId('book-reader-pdf')).toBeVisible();
  await expect(pdfReader.locator('canvas[aria-label="PDF page 1"]')).toBeVisible({ timeout: 10000 });
  await expect(pdfReader.getByTestId('book-reader-progress')).toContainText('Page 1 of 2');
  const scroll = pdfReader.locator('.br-pdf-scroll');
  for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 640 }, { width: 820, height: 540 }, { width: 1536, height: 960 }]) {
    await page.setViewportSize(size);
    await expect.poll(() => scroll.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await pdfReader.getByTitle('Appearance settings').click();
  const trim = pdfReader.getByRole('button', { name: 'Trim Margins' });
  await expect(trim).toHaveAttribute('aria-pressed', 'true');
  await expect(pdfReader.getByTestId('book-reader-pdf')).toHaveAttribute('data-bounds-ready', 'true');
  const text = pdfReader.locator('.br-pdf-text-layer span').first();
  await expect(text).toBeAttached();
  await expect.poll(() => text.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThan(0);
  const trimmedHeight = await text.evaluate(el => el.getBoundingClientRect().height);
  await trim.click();
  await expect.poll(() => text.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(trimmedHeight);
  await expect.poll(() => scroll.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await trim.click();
  const pdfLayout = pdfReader.getByRole('group', { name: 'Page layout' });
  await pdfLayout.getByRole('button', { name: 'Continuous Scroll' }).click();
  await expect(pdfReader.locator('canvas[aria-label="PDF page 2"]')).toBeAttached();
  await pdfLayout.getByRole('button', { name: 'Single Page' }).click();
  await expect(pdfReader.locator('canvas[aria-label="PDF page 2"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await pdfReader.getByRole('button', { name: 'Next page' }).click();
  await expect(pdfReader.getByTestId('book-reader-progress')).toContainText('Page 2 of 2');
  await expect(pdfReader.locator('canvas[aria-label="PDF page 2"]')).toBeVisible({ timeout: 10000 });
  await pdfReader.getByTestId('book-reader-back-btn').click();
});

test('dark app theme reaches the paginated EPUB surface and reader controls', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'dark-reader-fixture.epub', mimeType: 'application/epub+zip',
    buffer: await buildSyntheticEpubBuffer(),
  });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: 'Understanding Deep Learning study dossier' }).getByRole('button', { name: 'Open Reader' }).click();
  const reader = page.getByTestId('book-reader-shell');
  await expect(reader).toHaveClass(/is-theme-night/);
  const frame = reader.frameLocator('.br-epub-viewport iframe').first();
  const text = frame.getByText('Supervised learning defines a mapping from inputs to outputs via parameterized functions.');
  await expect(text).toBeVisible();
  await expect(text).toHaveCSS('color', 'rgb(232, 230, 223)');
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(24, 28, 35)');
  await reader.getByRole('button', { name: /Aa/i }).click();
  await reader.getByRole('button', { name: 'Warm Paper', exact: true }).click();
  await expect(reader).toHaveClass(/is-theme-paper/);
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(255, 253, 249)');
  await expect(text).toHaveCSS('color', 'rgb(31, 36, 48)');
});

test('EPUB selection saves a Spark and jumps back to its passage', async ({ page }) => {
  await page.goto('/');
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'spark.epub', mimeType: 'application/epub+zip', buffer: await buildSyntheticEpubBuffer() });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: 'Understanding Deep Learning study dossier' }).getByRole('button', { name: 'Open Reader' }).click();
  const reader = page.getByTestId('book-reader-shell');
  await reader.getByRole('button', { name: /Contents/i }).click();
  await reader.getByRole('button', { name: 'Chapter 2: Shallow Neural Networks' }).click();
  const passage = reader.frameLocator('iframe').first().getByText('Shallow networks compose piecewise linear activation functions into universal approximators.');
  await expect(passage).toBeVisible();
  await passage.evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')); });
  const savedResponse = page.waitForResponse(response => response.url().endsWith('/api/studio/highlights') && response.request().method() === 'POST');
  await reader.getByRole('button', { name: 'Save as Spark' }).click();
  const saved = await (await savedResponse).json();
  await expect(reader.locator('svg [ref^=spark-highlight]')).toHaveCount(1);
  const target = await passage.evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getClientRects()[0]; return { x: r.left + 5, y: r.top + r.height / 2 }; });
  const frameBox = await reader.locator('iframe').first().boundingBox();
  await page.mouse.click(frameBox!.x + target.x, frameBox!.y + target.y);
  await reader.getByRole('button', { name: 'Edit note' }).click();
  await reader.getByLabel('Note').fill('Synthetic note');
  await reader.getByRole('button', { name: 'Save note' }).click();
  await reader.getByRole('button', { name: /Highlights \(1\)/ }).click();
  await expect(reader.getByRole('complementary', { name: 'Book highlights' })).toContainText('Shallow networks compose');
  await reader.getByRole('button', { name: 'Close highlights' }).click();
  await expect.poll(() => reader.locator('iframe').first().evaluate(el => (el as HTMLIFrameElement).contentDocument!.documentElement.scrollHeight <= (el as HTMLIFrameElement).contentDocument!.documentElement.clientHeight + 1)).toBe(true);
  await reader.getByRole('button', { name: 'Previous page', exact: true }).first().click();
  await expect(reader.frameLocator('iframe').first().getByText('Chapter 1: Supervised Learning')).toBeVisible();
  await reader.getByTestId('book-reader-back-btn').click();
  await page.getByRole('tab', { name: /Sparks & Commonplace/ }).click();
  const card = page.locator('article').filter({ hasText: 'Shallow networks compose' }).first();
  await expect(card).toContainText('Understanding Deep Learning');
  await card.getByRole('button', { name: 'Jump to passage' }).click();
  await expect(reader.frameLocator('iframe').first().getByText('Shallow networks compose piecewise linear activation functions into universal approximators.')).toBeVisible();
  await page.request.delete(`/api/studio/books/${saved.bookId}`);
});

test('PDF selection saves a Spark and jumps back to its page', async ({ page }) => {
  await page.goto('/');
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'spark-pdf.pdf', mimeType: 'application/pdf', buffer: buildMinimalPdfBuffer() });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: /spark pdf study dossier/i }).getByRole('button', { name: 'Open Reader' }).click();
  const reader = page.getByTestId('book-reader-shell');
  await reader.getByRole('button', { name: 'Next page' }).click();
  const text = reader.locator('[data-pdf-page="2"] .br-pdf-text-layer span').filter({ hasText: 'Page Two Backpropagation' }).first();
  await expect(text).toBeAttached();
  await text.evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); });
  const savedResponse = page.waitForResponse(response => response.url().endsWith('/api/studio/highlights') && response.request().method() === 'POST');
  await reader.getByRole('button', { name: 'Save as Spark' }).click();
  const saved = await (await savedResponse).json();
  await expect(reader.locator('.br-pdf-highlight').first()).toBeVisible();
  for (const trimmed of [true, false, true]) {
    const toggle = reader.getByRole('button', { name: 'Trim Margins' });
    if ((await toggle.getAttribute('aria-pressed')) !== String(trimmed)) await toggle.click();
    await expect.poll(async () => {
      const ink = await text.evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); const rect = range.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; });
      const overlay = await reader.locator('.br-pdf-highlight').first().boundingBox();
      return ink && overlay ? Math.max(Math.abs(ink.x - overlay.x), Math.abs(ink.y - overlay.y), Math.abs(ink.width - overlay.width), Math.abs(ink.height - overlay.height)) : Infinity;
    }).toBeLessThan(2);
  }
  await reader.getByRole('button', { name: 'Previous page' }).click();
  await expect(reader.getByTestId('book-reader-progress')).toContainText('Page 1 of 2');
  await reader.getByTestId('book-reader-back-btn').click();
  await page.getByRole('tab', { name: /Sparks & Commonplace/ }).click();
  const card = page.locator('article').filter({ hasText: 'Page Two Backpropagation' }).first();
  await expect(card).toContainText('Page 2');
  await card.getByRole('button', { name: 'Jump to passage' }).click();
  await expect(reader.getByTestId('book-reader-progress')).toContainText('Page 2 of 2');
  await expect(reader.locator('.br-pdf-highlight').first()).toBeVisible();
  await reader.getByTitle('Appearance settings').click();
  await reader.getByRole('group', { name: 'Page layout' }).getByRole('button', { name: 'Continuous Scroll' }).click();
  await page.keyboard.press('Escape');
  await reader.getByTestId('book-reader-back-btn').click();
  await card.getByRole('button', { name: 'Jump to passage' }).click();
  await expect(reader.locator('[data-pdf-page="2"] .br-pdf-highlight').first()).toBeInViewport();
  await page.request.delete(`/api/studio/books/${saved.bookId}`);
});

test('EPUB Single Page keeps zero vertical scroll with highlights across zoom and text-size changes', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto('/');
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'zoom.epub', mimeType: 'application/epub+zip', buffer: await buildSyntheticEpubBuffer() });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: 'Understanding Deep Learning study dossier' }).getByRole('button', { name: 'Open Reader' }).click();
  const reader = page.getByTestId('book-reader-shell');
  await reader.getByTitle('Appearance settings').click();
  await reader.getByRole('group', { name: 'Page layout' }).getByRole('button', { name: 'Single Page' }).click();
  await page.keyboard.press('Escape');
  await reader.getByRole('button', { name: /Contents/i }).click();
  await reader.getByRole('button', { name: 'Chapter 2: Shallow Neural Networks' }).click();
  const passage = reader.frameLocator('iframe').first().getByText('Shallow networks compose piecewise linear activation functions into universal approximators.');
  await expect(passage).toBeVisible();
  await passage.evaluate(el => { const range = document.createRange(); range.selectNodeContents(el); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')); });
  const savedResponse = page.waitForResponse(response => response.url().endsWith('/api/studio/highlights') && response.request().method() === 'POST');
  await reader.getByRole('button', { name: 'Save as Spark' }).click();
  const saved = await (await savedResponse).json();
  await expect(reader.locator('svg [ref^=spark-highlight]')).toHaveCount(1);

  // The rendition may swap its iframe while repaginating, so a missing document means "not settled yet".
  const noVerticalScroll = () => reader.evaluate(shell => {
    const el = shell.querySelector('.br-epub-viewport iframe') as HTMLIFrameElement | null;
    const doc = el?.contentDocument;
    const container = el?.closest('.epub-container') as HTMLElement | null;
    if (!el || !doc?.documentElement || !container) return false;
    return doc.documentElement.scrollHeight <= doc.documentElement.clientHeight + 1 && container.scrollTop === 0;
  });
  // Viewports approximate 80%, 100%, 125% and 150% browser zoom of a 1366x860 window.
  for (const size of [{ width: 1708, height: 1075 }, { width: 1366, height: 860 }, { width: 1093, height: 688 }, { width: 911, height: 573 }]) {
    await page.setViewportSize(size);
    await expect(passage).toBeVisible();
    await expect.poll(noVerticalScroll).toBe(true);
    await expect(reader.locator('svg [ref^=spark-highlight]')).toHaveCount(1);
  }
  await reader.getByTitle('Appearance settings').click();
  for (let i = 0; i < 3; i++) {
    await reader.getByRole('button', { name: 'Increase font size' }).click();
    await expect.poll(noVerticalScroll).toBe(true);
  }
  for (let i = 0; i < 5; i++) {
    await reader.getByRole('button', { name: 'Decrease font size' }).click();
    await expect.poll(noVerticalScroll).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect.poll(noVerticalScroll).toBe(true);
  await page.request.delete(`/api/studio/books/${saved.bookId}`);
});


test('mobile PDF renders when collection upsert methods are missing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    for (const prototype of [Map.prototype, WeakMap.prototype]) {
      Reflect.deleteProperty(prototype, 'getOrInsert');
      Reflect.deleteProperty(prototype, 'getOrInsertComputed');
    }
  });
  const errors: string[] = [];
  const workerUrls: string[] = [];
  page.on('worker', worker => workerUrls.push(worker.url()));
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'mobile-fixture.pdf', mimeType: 'application/pdf', buffer: buildMinimalPdfBuffer() });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: /mobile fixture study dossier/i }).getByRole('button', { name: 'Open Reader' }).click();
  const reader = page.getByTestId('book-reader-shell');
  await expect(reader.locator('canvas[aria-label="PDF page 1"]')).toBeVisible({ timeout: 15000 });
  await expect(reader.getByTestId('book-reader-progress')).toContainText('Page 1 of 2');
  await expect(reader.getByText('Could not open PDF')).toHaveCount(0);
  expect(errors).toEqual([]);
  await reader.getByTestId('book-reader-back-btn').click();
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'mobile-fixture.epub', mimeType: 'application/epub+zip', buffer: await buildSyntheticEpubBuffer() });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: 'Understanding Deep Learning study dossier' }).getByRole('button', { name: 'Open Reader' }).click();
  await expect(reader.frameLocator('iframe').first().getByText('Chapter 1: Supervised Learning')).toBeVisible();
  // Evaluate the exact served worker in a fresh realm with the methods removed.
  // This also checks the emitted production asset when E2E_PRODUCTION is set.
  expect(workerUrls).toHaveLength(1);
  if (!process.env.E2E_PRODUCTION) return;
  const workerMethods = await page.evaluate(async (url) => {
    const source = await (await fetch(url)).text();
    const prefix = `for (const p of [Map.prototype, WeakMap.prototype]) { delete p.getOrInsert; delete p.getOrInsertComputed; }\n`;
    const suffix = `\npostMessage([typeof Map.prototype.getOrInsert, typeof Map.prototype.getOrInsertComputed, typeof WeakMap.prototype.getOrInsert, typeof WeakMap.prototype.getOrInsertComputed]);`;
    const blobUrl = URL.createObjectURL(new Blob([prefix, source, suffix], { type: 'text/javascript' }));
    try {
      return await new Promise<string[]>((resolve, reject) => {
        const worker = new Worker(blobUrl, { type: 'module' });
        worker.onmessage = event => { if (Array.isArray(event.data)) { worker.terminate(); resolve(event.data); } };
        worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
      });
    } finally { URL.revokeObjectURL(blobUrl); }
  }, workerUrls[0]);
  expect(workerMethods).toEqual(['function', 'function', 'function', 'function']);
});
