import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {
  columnWidthToCh,
  type BookFileFormat,
  type ReaderEngineHandle,
  type ReaderPrefs,
  type ReaderSearchResult,
  type ReaderTocItem,
  type ReadingLocationUpdate,
} from './bookReaderTypes';

interface MarkdownBookReaderProps {
  bookId: number;
  format: Extract<BookFileFormat, 'md' | 'txt'>;
  prefs: ReaderPrefs;
  initialLocator: string;
  initialTotalPages: number;
  onTocChange: (items: ReaderTocItem[]) => void;
  onLocationChange: (loc: ReadingLocationUpdate) => void;
  onReady: () => void;
  onError: (message: string) => void;
}

function slugifyHeading(text: string, index: number): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `br-h-${index}-${base || 'section'}`;
}

function extractNodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (React.isValidElement(node)) {
    return extractNodeText((node.props as { children?: React.ReactNode }).children);
  }
  return '';
}

export const MarkdownBookReader = forwardRef<ReaderEngineHandle, MarkdownBookReaderProps>(
  function MarkdownBookReader(
    {
      bookId,
      format,
      prefs,
      initialLocator,
      initialTotalPages,
      onTocChange,
      onLocationChange,
      onReady,
      onError,
    },
    ref,
  ) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const [rawText, setRawText] = useState<string>('');
    const [loaded, setLoaded] = useState(false);
    const [activeSearchTarget, setActiveSearchTarget] = useState<string | null>(null);
    const restoredRef = useRef(false);

    // Fetch raw UTF-8 text from backend
    useEffect(() => {
      const controller = new AbortController();
      setLoaded(false);
      restoredRef.current = false;

      fetch(`/api/books/${bookId}/file`, {
        signal: controller.signal,
        mode: 'same-origin',
        cache: 'no-store',
      })
        .then(async (res) => {
          if (!res.ok) throw new Error('Could not load book text.');
          const text = await res.text();
          if (controller.signal.aborted) return;
          setRawText(text);
          setLoaded(true);
          onReady();
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          onError(err instanceof Error ? err.message : 'Failed to load book.');
        });

      return () => controller.abort();
    }, [bookId, onReady, onError]);

    // Extract TOC items & plain-text paragraphs
    const { tocItems, txtParagraphs, estimatedPages } = useMemo(() => {
      const words = rawText.trim() ? rawText.trim().split(/\s+/).length : 0;
      const pages = Math.max(1, initialTotalPages || Math.ceil(words / 300));

      if (format === 'md') {
        const items: ReaderTocItem[] = [];
        let inCodeFence = false;
        let headingIdx = 0;
        for (const line of rawText.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
            inCodeFence = !inCodeFence;
            continue;
          }
          if (inCodeFence) continue;
          const match = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed);
          if (match) {
            const level = match[1].length;
            const label = match[2].trim();
            const id = slugifyHeading(label, headingIdx++);
            items.push({ id, label, target: id, level });
          }
        }
        return { tocItems: items, txtParagraphs: [] as string[], estimatedPages: pages };
      }

      // Plain text paragraphs + simple chapter heading detection
      const blocks = rawText
        .split(/\r?\n\s*\r?\n/)
        .map((p) => p.trim())
        .filter(Boolean);
      const items: ReaderTocItem[] = [];
      blocks.forEach((block, idx) => {
        const firstLine = block.split(/\r?\n/, 1)[0].trim();
        if (
          firstLine.length > 0 &&
          firstLine.length <= 90 &&
          /^(chapter|part|section|book|prologue|epilogue|appendix)\b/i.test(firstLine)
        ) {
          items.push({
            id: `br-p-${idx}`,
            label: firstLine,
            target: `br-p-${idx}`,
            level: /^part\b/i.test(firstLine) ? 1 : 2,
          });
        }
      });
      return { tocItems: items, txtParagraphs: blocks, estimatedPages: pages };
    }, [rawText, format, initialTotalPages]);

    useEffect(() => {
      onTocChange(tocItems);
    }, [tocItems, onTocChange]);

    const emitScrollLocation = useCallback(() => {
      const el = scrollRef.current;
      if (!el) return;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const ratio = maxScroll > 0 ? Math.max(0, Math.min(1, el.scrollTop / maxScroll)) : 0;
      const pct = Math.round(ratio * 1000) / 10;
      const currentPage = Math.max(
        1,
        Math.min(estimatedPages, Math.round(ratio * (estimatedPages - 1)) + 1),
      );

      let chapterLabel = '';
      if (tocItems.length > 0) {
        const containerTop = el.getBoundingClientRect().top;
        for (const item of tocItems) {
          const targetEl = el.querySelector<HTMLElement>(`#${CSS.escape(item.target)}`);
          if (targetEl && targetEl.getBoundingClientRect().top - containerTop <= 80) {
            chapterLabel = item.label;
          }
        }
      }

      onLocationChange({
        locatorType: 'scroll',
        locatorValue: ratio.toFixed(4),
        progressPct: pct,
        currentPage,
        totalPages: estimatedPages,
        chapterLabel,
      });
    }, [estimatedPages, tocItems, onLocationChange]);

    // Restore initial scroll ratio once loaded
    useEffect(() => {
      if (!loaded || restoredRef.current) return;
      restoredRef.current = true;
      const el = scrollRef.current;
      if (!el) return;
      const parsed = Number.parseFloat(initialLocator);
      window.requestAnimationFrame(() => {
        if (!scrollRef.current) return;
        if (!Number.isNaN(parsed) && parsed > 0 && parsed <= 1) {
          const maxScroll = Math.max(0, scrollRef.current.scrollHeight - scrollRef.current.clientHeight);
          scrollRef.current.scrollTop = Math.round(parsed * maxScroll);
        }
        emitScrollLocation();
      });
    }, [loaded, initialLocator, emitScrollLocation]);

    useImperativeHandle(
      ref,
      () => ({
        prev: () => {
          const el = scrollRef.current;
          if (!el) return;
          el.scrollBy({ top: -Math.round(el.clientHeight * 0.85), behavior: 'smooth' });
        },
        next: () => {
          const el = scrollRef.current;
          if (!el) return;
          el.scrollBy({ top: Math.round(el.clientHeight * 0.85), behavior: 'smooth' });
        },
        goTo: (target: string) => {
          const el = scrollRef.current;
          if (!el) return;
          const node = el.querySelector<HTMLElement>(`#${CSS.escape(target)}`);
          if (node) {
            node.scrollIntoView({ behavior: 'smooth', block: 'start' });
            setActiveSearchTarget(target);
            window.setTimeout(() => {
              emitScrollLocation();
            }, 250);
          }
        },
        seekPercent: (pct: number) => {
          const el = scrollRef.current;
          if (!el) return;
          const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
          el.scrollTop = Math.round((Math.max(0, Math.min(100, pct)) / 100) * maxScroll);
          emitScrollLocation();
        },
        search: async (query: string): Promise<ReaderSearchResult[]> => {
          const q = query.trim().toLowerCase();
          if (!q || !scrollRef.current) return [];
          const results: ReaderSearchResult[] = [];
          const nodes = scrollRef.current.querySelectorAll<HTMLElement>(
            'h1, h2, h3, h4, p, li, blockquote',
          );
          let idx = 0;
          for (const node of Array.from(nodes)) {
            const text = (node.textContent || '').trim();
            const pos = text.toLowerCase().indexOf(q);
            if (pos === -1) continue;
            if (!node.id) {
              node.id = `br-match-${idx}`;
            }
            const start = Math.max(0, pos - 40);
            const end = Math.min(text.length, pos + q.length + 80);
            const excerpt =
              (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
            results.push({
              id: `md-sr-${idx++}`,
              label: `Match ${idx}`,
              excerpt,
              target: node.id,
            });
            if (results.length >= 40) break;
          }
          return results;
        },
      }),
      [emitScrollLocation],
    );

    // Deterministic heading counter for react-markdown render
    let renderHeadingIndex = 0;
    const makeHeading = (Tag: 'h1' | 'h2' | 'h3' | 'h4') => {
      return ({ children }: { children?: React.ReactNode }) => {
        const text = extractNodeText(children);
        const id = slugifyHeading(text, renderHeadingIndex++);
        return <Tag id={id}>{children}</Tag>;
      };
    };

    return (
      <div
        ref={scrollRef}
        className="br-md-scroll"
        onScroll={emitScrollLocation}
        data-testid="book-reader-markdown"
      >
        <article
          className={`br-md-article is-${prefs.fontFamily}`}
          style={{
            maxWidth: columnWidthToCh(prefs.columnWidth),
            fontSize: `${prefs.fontSize}px`,
            lineHeight: prefs.lineHeight,
          }}
        >
          {format === 'md' ? (
            <Markdown
              remarkPlugins={[remarkGfm, remarkMath]}
              rehypePlugins={[rehypeKatex]}
              components={{
                h1: makeHeading('h1'),
                h2: makeHeading('h2'),
                h3: makeHeading('h3'),
                h4: makeHeading('h4'),
              }}
            >
              {rawText}
            </Markdown>
          ) : (
            txtParagraphs.map((para, idx) => {
              const id = `br-p-${idx}`;
              const isHeading = tocItems.some((t) => t.target === id);
              return isHeading ? (
                <h2
                  key={id}
                  id={id}
                  className={`br-md-paragraph${activeSearchTarget === id ? ' is-search-hit' : ''}`}
                >
                  {para}
                </h2>
              ) : (
                <p
                  key={id}
                  id={id}
                  className={`br-md-paragraph${activeSearchTarget === id ? ' is-search-hit' : ''}`}
                  style={{ whiteSpace: 'pre-line' }}
                >
                  {para}
                </p>
              );
            })
          )}
        </article>
      </div>
    );
  },
);
