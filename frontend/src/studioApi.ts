import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './academicShared';
import type {
  Book,
  BookCategory,
  BookDraft,
  BookStatus,
  Highlight,
  HighlightDraft,
  Interaction,
  InteractionChannel,
  LabItem,
  LabItemDraft,
  PeopleEvent,
  PeopleEventDraft,
  Person,
  PersonDraft,
  StudioState,
} from './studioTypes';

async function parseErrorMessage(res: Response): Promise<string> {
  const text = await res.text();
  if (!text) return `Request failed (${res.status})`;
  try {
    const data = JSON.parse(text) as { detail?: string };
    if (typeof data.detail === 'string' && data.detail) return data.detail;
  } catch {
    // Plain text fallback
  }
  return text;
}

const EMPTY_STATE: StudioState = {
  today: new Date().toISOString().slice(0, 10),
  books: [],
  highlights: [],
  labItems: [],
  people: [],
  interactions: [],
  events: [],
};

function stripId<T extends { id: number }>(obj: T): Omit<T, 'id'> {
  const { id: _id, ...rest } = obj;
  void _id;
  return rest;
}

export function useStudioStore() {
  const [state, setState] = useState<StudioState>(EMPTY_STATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const debouncedTimers = useRef<Record<string, number>>({});
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const data = await api<StudioState>('/studio/state');
      setState(data);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      Object.values(debouncedTimers.current).forEach((t) => window.clearTimeout(t));
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, [refresh]);

  const schedulePut = useCallback((key: string, fn: () => Promise<void>, immediate: boolean) => {
    if (debouncedTimers.current[key]) {
      window.clearTimeout(debouncedTimers.current[key]);
      delete debouncedTimers.current[key];
    }
    if (immediate) {
      return fn();
    }
    debouncedTimers.current[key] = window.setTimeout(() => {
      delete debouncedTimers.current[key];
      void fn();
    }, 450);
    return Promise.resolve();
  }, []);

  // --- Books ---
  const createBook = useCallback(
    async (draft: BookDraft): Promise<Book> => {
      const created = await api<Book>('/studio/books', 'POST', draft);
      setState((prev) => ({ ...prev, books: [created, ...prev.books] }));
      setError('');
      showToast('Book added to shelf');
      return created;
    },
    [showToast],
  );

  const updateBook = useCallback(
    async (book: Book, immediate = false) => {
      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => (b.id === book.id ? book : b)),
      }));
      await schedulePut(
        `book:${book.id}`,
        async () => {
          try {
            const { id: _id, digital_copy: _dc, ...payload } = book;
            void _id;
            void _dc;
            const saved = await api<Book>(`/studio/books/${book.id}`, 'PUT', payload);
            setState((prev) => ({
              ...prev,
              books: prev.books.map((b) => (b.id === saved.id ? saved : b)),
            }));
            setError('');
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        },
        immediate,
      );
    },
    [schedulePut],
  );

  const uploadBookFile = useCallback(
    async (bookId: number, file: File): Promise<Book> => {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`/api/books/${bookId}/file`, {
        method: 'POST',
        body: form,
      });
      if (!res.ok) {
        throw new Error(await parseErrorMessage(res));
      }
      const data = (await res.json()) as { book: Book };
      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => (b.id === data.book.id ? data.book : b)),
      }));
      showToast(`Attached ${file.name}`);
      return data.book;
    },
    [showToast],
  );

  const importDigitalBook = useCallback(
    async (
      file: File,
      meta?: { title?: string; author?: string; category?: BookCategory; status?: BookStatus },
    ): Promise<Book> => {
      const form = new FormData();
      form.append('file', file);
      if (meta?.title) form.append('title', meta.title);
      if (meta?.author) form.append('author', meta.author);
      if (meta?.category) form.append('category', meta.category);
      if (meta?.status) form.append('status', meta.status);
      const res = await fetch('/api/books/import-file', {
        method: 'POST',
        body: form,
      });
      if (!res.ok) {
        throw new Error(await parseErrorMessage(res));
      }
      const created = (await res.json()) as Book;
      setState((prev) => ({ ...prev, books: [created, ...prev.books] }));
      showToast(`Imported ${created.title}`);
      return created;
    },
    [showToast],
  );

  const deleteBookFile = useCallback(
    async (bookId: number): Promise<Book> => {
      const res = await api<{ ok: boolean; book: Book }>(`/books/${bookId}/file`, 'DELETE');
      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => (b.id === res.book.id ? res.book : b)),
      }));
      showToast('Digital copy removed');
      return res.book;
    },
    [showToast],
  );

  const syncBookFromReader = useCallback(
    (update: {
      bookId: number;
      status: BookStatus;
      currentPage: number;
      totalPages: number;
      progressPct: number;
      chapterLabel: string;
    }) => {
      setState((prev) => ({
        ...prev,
        books: prev.books.map((b) => {
          if (b.id !== update.bookId) return b;
          return {
            ...b,
            status: update.status,
            currentPage: update.currentPage,
            totalPages: update.totalPages,
            digital_copy: b.digital_copy
              ? {
                  ...b.digital_copy,
                  progress_pct: update.progressPct,
                  chapter_label: update.chapterLabel,
                }
              : b.digital_copy,
          };
        }),
      }));
    },
    [],
  );

  const deleteBook = useCallback(
    async (bookId: number) => {
      await api(`/studio/books/${bookId}`, 'DELETE');
      setState((prev) => ({
        ...prev,
        books: prev.books.filter((b) => b.id !== bookId),
        highlights: prev.highlights.filter((h) => h.bookId !== bookId),
      }));
      showToast('Book removed');
    },
    [showToast],
  );

  // --- Highlights / Sparks ---
  const createHighlight = useCallback(
    async (draft: HighlightDraft): Promise<Highlight> => {
      const created = await api<Highlight>('/studio/highlights', 'POST', draft);
      setState((prev) => ({ ...prev, highlights: [created, ...prev.highlights] }));
      setError('');
      showToast('Spark captured');
      return created;
    },
    [showToast],
  );

  const markHighlightReviewed = useCallback(
    async (highlightId: number) => {
      const updated = await api<Highlight>(`/studio/highlights/${highlightId}/review`, 'POST');
      setState((prev) => ({
        ...prev,
        highlights: prev.highlights.map((h) => (h.id === updated.id ? updated : h)),
      }));
      showToast('Marked reviewed');
    },
    [showToast],
  );

  const deleteHighlight = useCallback(
    async (highlightId: number) => {
      await api(`/studio/highlights/${highlightId}`, 'DELETE');
      setState((prev) => ({
        ...prev,
        highlights: prev.highlights.filter((h) => h.id !== highlightId),
        labItems: prev.labItems.map((i) =>
          i.sourceHighlightId === highlightId ? { ...i, sourceHighlightId: null } : i,
        ),
      }));
      showToast('Spark removed');
    },
    [showToast],
  );

  const promoteHighlightToLab = useCallback(
    async (highlightId: number): Promise<{ item: LabItem; created: boolean }> => {
      const res = await api<{ item: LabItem; created: boolean }>(
        `/studio/highlights/${highlightId}/promote`,
        'POST',
      );
      setState((prev) => {
        const exists = prev.labItems.some((i) => i.id === res.item.id);
        return {
          ...prev,
          labItems: exists
            ? prev.labItems.map((i) => (i.id === res.item.id ? res.item : i))
            : [res.item, ...prev.labItems],
        };
      });
      showToast(res.created ? 'Promoted spark to Lab' : 'Opened linked Lab entry');
      return res;
    },
    [showToast],
  );

  // --- Lab Items ---
  const createLabItem = useCallback(
    async (draft: LabItemDraft): Promise<LabItem> => {
      const created = await api<LabItem>('/studio/lab', 'POST', draft);
      setState((prev) => ({ ...prev, labItems: [created, ...prev.labItems] }));
      setError('');
      showToast('Lab entry created');
      return created;
    },
    [showToast],
  );

  const updateLabItem = useCallback(
    async (item: LabItem, immediate = false) => {
      setState((prev) => ({
        ...prev,
        labItems: prev.labItems.map((i) => (i.id === item.id ? item : i)),
      }));
      await schedulePut(
        `lab:${item.id}`,
        async () => {
          try {
            const saved = await api<LabItem>(`/studio/lab/${item.id}`, 'PUT', stripId(item));
            setState((prev) => ({
              ...prev,
              labItems: prev.labItems.map((i) => (i.id === saved.id ? saved : i)),
            }));
            setError('');
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        },
        immediate,
      );
    },
    [schedulePut],
  );

  const deleteLabItem = useCallback(
    async (itemId: number) => {
      await api(`/studio/lab/${itemId}`, 'DELETE');
      setState((prev) => ({
        ...prev,
        labItems: prev.labItems.filter((i) => i.id !== itemId),
      }));
      showToast('Removed from Lab');
    },
    [showToast],
  );

  // --- People ---
  const createPerson = useCallback(
    async (draft: PersonDraft): Promise<Person> => {
      const created = await api<Person>('/studio/people', 'POST', draft);
      setState((prev) => ({ ...prev, people: [created, ...prev.people] }));
      setError('');
      showToast(`Added ${created.name}`);
      return created;
    },
    [showToast],
  );

  const updatePerson = useCallback(
    async (person: Person, immediate = false) => {
      setState((prev) => ({
        ...prev,
        people: prev.people.map((p) => (p.id === person.id ? person : p)),
      }));
      await schedulePut(
        `person:${person.id}`,
        async () => {
          try {
            const saved = await api<Person>(`/studio/people/${person.id}`, 'PUT', stripId(person));
            setState((prev) => ({
              ...prev,
              people: prev.people.map((p) => (p.id === saved.id ? saved : p)),
            }));
            setError('');
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          }
        },
        immediate,
      );
    },
    [schedulePut],
  );

  const deletePerson = useCallback(
    async (personId: number) => {
      await api(`/studio/people/${personId}`, 'DELETE');
      setState((prev) => ({
        ...prev,
        people: prev.people.filter((p) => p.id !== personId),
        interactions: prev.interactions.filter((i) => i.personId !== personId),
        events: prev.events.map((ev) =>
          ev.personId === personId ? { ...ev, personId: null } : ev,
        ),
      }));
      showToast('Contact removed');
    },
    [showToast],
  );

  const logInteraction = useCallback(
    async (
      personId: number,
      payload: {
        date: string;
        channel: InteractionChannel;
        summary: string;
        followUp: string;
        nextAskAbout?: string;
      },
    ) => {
      const res = await api<{ interaction: Interaction; person: Person }>(
        `/studio/people/${personId}/interactions`,
        'POST',
        payload,
      );
      setState((prev) => ({
        ...prev,
        interactions: [res.interaction, ...prev.interactions],
        people: prev.people.map((p) => (p.id === res.person.id ? res.person : p)),
      }));
      showToast('Catch-up logged');
    },
    [showToast],
  );

  // --- People Events ---
  const createEvent = useCallback(
    async (draft: PeopleEventDraft): Promise<PeopleEvent> => {
      const res = await api<{ event: PeopleEvent; person: Person | null }>(
        '/studio/events',
        'POST',
        draft,
      );
      setState((prev) => ({
        ...prev,
        events: [...prev.events, res.event].sort((a, b) => a.date.localeCompare(b.date)),
        people: res.person
          ? prev.people.map((p) => (p.id === res.person!.id ? res.person! : p))
          : prev.people,
      }));
      showToast('Event added');
      return res.event;
    },
    [showToast],
  );

  const updateEvent = useCallback(
    async (ev: PeopleEvent) => {
      const res = await api<{ event: PeopleEvent; person: Person | null }>(
        `/studio/events/${ev.id}`,
        'PUT',
        stripId(ev),
      );
      setState((prev) => ({
        ...prev,
        events: prev.events
          .map((e) => (e.id === res.event.id ? res.event : e))
          .sort((a, b) => a.date.localeCompare(b.date)),
      }));
      showToast('Event updated');
    },
    [showToast],
  );

  const deleteEvent = useCallback(
    async (eventId: number) => {
      await api(`/studio/events/${eventId}`, 'DELETE');
      setState((prev) => ({
        ...prev,
        events: prev.events.filter((e) => e.id !== eventId),
      }));
      showToast('Event removed');
    },
    [showToast],
  );

  return {
    state,
    loading,
    error,
    toast,
    showToast,
    refresh,
    createBook,
    updateBook,
    deleteBook,
    uploadBookFile,
    importDigitalBook,
    deleteBookFile,
    syncBookFromReader,
    createHighlight,
    markHighlightReviewed,
    deleteHighlight,
    promoteHighlightToLab,
    createLabItem,
    updateLabItem,
    deleteLabItem,
    createPerson,
    updatePerson,
    deletePerson,
    logInteraction,
    createEvent,
    updateEvent,
    deleteEvent,
  };
}
