import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowUpRight,
  Bookmark,
  BookMarked,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  FlaskConical,
  FolderCog,
  GraduationCap,
  Inbox,
  Link2,
  Loader2,
  Plus,
  RotateCcw,
  Search,
  Send,
  Shield,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from './academicShared';
import './resources.css';

export type ResourceSourceType = 'x' | 'article' | 'github' | 'paper' | 'video' | 'tool' | 'other';
export type ResourceStatus = 'inbox' | 'reference' | 'archived';
export type PaletteColor = 'indigo' | 'forest' | 'sage' | 'amber' | 'coral' | 'slate' | 'teal' | 'stone';

export interface ResourceCategory {
  id: number;
  name: string;
  color: PaletteColor;
  sort_order: number;
  item_count: number;
  created_at: string;
}

export interface PromotedTarget {
  target: 'learning' | 'lab' | 'spark';
  target_id: number;
  path_id?: number;
  label: string;
  created_at: string;
}

export interface ResourceItem {
  id: number;
  url: string;
  title: string;
  source_type: ResourceSourceType;
  author: string;
  domain: string;
  thumbnail_url: string;
  category_id: number | null;
  category_name: string;
  category_color: PaletteColor;
  tags: string[];
  status: ResourceStatus;
  note: string;
  snapshot_text: string;
  promoted_targets: PromotedTarget[];
  created_at: string;
  updated_at: string;
}

interface ResourcesListResponse {
  items: ResourceItem[];
  categories: ResourceCategory[];
  counts: {
    inbox: number;
    reference: number;
    archived: number;
    all: number;
  };
}

interface UnfurlResponse {
  source_type: ResourceSourceType;
  domain: string;
  author: string;
  title: string;
  description: string;
  snapshot_text: string;
  thumbnail_url: string;
  unfurl_status: 'ok' | 'fallback';
  warning: string;
}

interface LearningPathOption {
  id: number;
  title: string;
}

interface MobileSetupInfo {
  local_origin_hint: string;
  capture_endpoint: string;
  tailscale_detected: boolean;
  tailscale_hostname: string | null;
}

export interface ResourceClipPrefill {
  seq: number;
  url: string;
  title: string;
  quote: string;
}

export interface ResourceJumpCommand {
  seq: number;
  resourceId: number;
}

interface ResourcesTabProps {
  clipPrefill?: ResourceClipPrefill | null;
  onConsumeClip?: () => void;
  jumpCommand?: ResourceJumpCommand | null;
  onConsumeJump?: () => void;
  onJumpToLearning?: (pathId: number, taskId: number) => void;
  onJumpToLab?: (labId: number) => void;
  onJumpToSpark?: (sparkId: number) => void;
}

const SOURCE_TYPES: { key: ResourceSourceType; label: string; short: string }[] = [
  { key: 'x', label: 'X / Thread', short: 'X' },
  { key: 'article', label: 'Article', short: 'Article' },
  { key: 'github', label: 'GitHub', short: 'GitHub' },
  { key: 'paper', label: 'Paper', short: 'Paper' },
  { key: 'video', label: 'Video', short: 'Video' },
  { key: 'tool', label: 'Tool', short: 'Tool' },
  { key: 'other', label: 'Other', short: 'Link' },
];

const SOURCE_SHORT: Record<ResourceSourceType, string> = {
  x: 'X',
  article: 'Article',
  github: 'GitHub',
  paper: 'Paper',
  video: 'Video',
  tool: 'Tool',
  other: 'Link',
};

const PALETTE_COLORS: { key: PaletteColor; label: string }[] = [
  { key: 'indigo', label: 'Indigo' },
  { key: 'forest', label: 'Forest' },
  { key: 'sage', label: 'Sage' },
  { key: 'amber', label: 'Amber' },
  { key: 'coral', label: 'Coral' },
  { key: 'slate', label: 'Slate' },
  { key: 'teal', label: 'Teal' },
  { key: 'stone', label: 'Stone' },
];

const LEARNING_KINDS = ['Article', 'Video', 'Book', 'Project', 'Other'] as const;

function normalizeInputUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(\/|$|\?)/.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

function parseTagsString(raw: string): string[] {
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

export default function ResourcesTab({
  clipPrefill,
  onConsumeClip,
  jumpCommand,
  onConsumeJump,
  onJumpToLearning,
  onJumpToLab,
  onJumpToSpark,
}: ResourcesTabProps) {
  const [items, setItems] = useState<ResourceItem[]>([]);
  const [categories, setCategories] = useState<ResourceCategory[]>([]);
  const [counts, setCounts] = useState({ inbox: 0, reference: 0, archived: 0, all: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // Filters
  const [statusFilter, setStatusFilter] = useState<ResourceStatus | 'all'>('inbox');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Quick-Paste Capture Bar state
  const [captureUrl, setCaptureUrl] = useState('');
  const [captureTitle, setCaptureTitle] = useState('');
  const [captureType, setCaptureType] = useState<ResourceSourceType>('article');
  const [captureAuthor, setCaptureAuthor] = useState('');
  const [captureCategoryId, setCaptureCategoryId] = useState<string>('');
  const [captureTags, setCaptureTags] = useState('');
  const [captureNote, setCaptureNote] = useState('');
  const [captureSnapshot, setCaptureSnapshot] = useState('');
  const [captureThumb, setCaptureThumb] = useState('');
  const [captureStatus, setCaptureStatus] = useState<ResourceStatus>('inbox');
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [unfurling, setUnfurling] = useState(false);
  const [unfurlNotice, setUnfurlNotice] = useState('');
  const [unfurlIsWarning, setUnfurlIsWarning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [prefillActive, setPrefillActive] = useState(false);

  // Detail / Reader Drawer
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [drawerItem, setDrawerItem] = useState<ResourceItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editUrl, setEditUrl] = useState('');
  const [editType, setEditType] = useState<ResourceSourceType>('article');
  const [editAuthor, setEditAuthor] = useState('');
  const [editCategoryId, setEditCategoryId] = useState<string>('');
  const [editStatus, setEditStatus] = useState<ResourceStatus>('inbox');
  const [editTags, setEditTags] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editSnapshot, setEditSnapshot] = useState('');
  const [drawerEditingSnapshot, setDrawerEditingSnapshot] = useState(false);
  const [drawerSaving, setDrawerSaving] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  // Promote Popover & Learning Paths
  const [promoteOpenId, setPromoteOpenId] = useState<number | null>(null);
  const [promoteMode, setPromoteMode] = useState<'menu' | 'learning' | 'lab'>('menu');
  const [learningPaths, setLearningPaths] = useState<LearningPathOption[]>([]);
  const [selectedPathId, setSelectedPathId] = useState<string>('');
  const [selectedLearningKind, setSelectedLearningKind] = useState<string>('');
  const [promoting, setPromoting] = useState(false);

  // Modals
  const [clipperOpen, setClipperOpen] = useState(false);
  const [clipperTab, setClipperTab] = useState<'desktop' | 'mobile'>('desktop');
  const [clipperCopied, setClipperCopied] = useState(false);
  const [clipperHint, setClipperHint] = useState('');
  const [mobileSetup, setMobileSetup] = useState<MobileSetupInfo | null>(null);
  const [copiedMobileField, setCopiedMobileField] = useState<string>('');
  const [manageCatsOpen, setManageCatsOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatColor, setNewCatColor] = useState<PaletteColor>('sage');
  const [catSaving, setCatSaving] = useState(false);
  const [renamingCatId, setRenamingCatId] = useState<number | null>(null);
  const [renameCatDraft, setRenameCatDraft] = useState('');

  const toastTimerRef = useRef<number | null>(null);
  const unfurlSeqRef = useRef(0);
  const lastUnfurledUrlRef = useRef('');
  const handledClipSeqRef = useRef<number>(0);
  const handledJumpSeqRef = useRef<number>(0);
  const bookmarkletLinkRef = useRef<HTMLAnchorElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(''), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const loadResources = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      params.set('status', statusFilter);
      if (categoryFilter !== 'all') params.set('category', categoryFilter);
      if (sourceFilter !== 'all') params.set('source_type', sourceFilter);
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      const res = await api<ResourcesListResponse>(`/resources?${params.toString()}`);
      setItems(res.items || []);
      setCategories(res.categories || []);
      setCounts(res.counts || { inbox: 0, reference: 0, archived: 0, all: 0 });
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, categoryFilter, sourceFilter, searchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadResources();
    }, searchQuery.trim() ? 120 : 0);
    return () => window.clearTimeout(timer);
  }, [loadResources, searchQuery]);

  // Default capture category to General (or active category filter)
  const generalCategoryId = useMemo(() => {
    const gen = categories.find((c) => c.name.toLowerCase() === 'general');
    return gen ? String(gen.id) : categories[0] ? String(categories[0].id) : '';
  }, [categories]);

  useEffect(() => {
    if (!captureCategoryId && generalCategoryId) {
      setCaptureCategoryId(generalCategoryId);
    }
  }, [captureCategoryId, generalCategoryId]);

  const loadLearningPaths = useCallback(async () => {
    try {
      const list = await api<LearningPathOption[]>('/learning/paths');
      setLearningPaths(list || []);
      if (list.length > 0) {
        setSelectedPathId((prev) => prev || String(list[0].id));
      }
    } catch {
      // Learning paths optional until opened
    }
  }, []);

  useEffect(() => {
    void loadLearningPaths();
  }, [loadLearningPaths]);

  const triggerUnfurl = useCallback(
    async (rawUrl: string, preserve?: { title?: string; quote?: string }) => {
      const normalized = normalizeInputUrl(rawUrl);
      if (!/^https?:\/\/[^/\s]+/i.test(normalized)) return;
      if (lastUnfurledUrlRef.current === normalized && !preserve) return;

      const seq = ++unfurlSeqRef.current;
      lastUnfurledUrlRef.current = normalized;
      setUnfurling(true);
      setUnfurlNotice('');
      setUnfurlIsWarning(false);

      try {
        const meta = await api<UnfurlResponse>('/resources/unfurl', 'POST', { url: normalized });
        if (unfurlSeqRef.current !== seq) return;
        setCaptureType(meta.source_type);
        setCaptureTitle((prev) => {
          if (preserve?.title && preserve.title.trim()) return preserve.title.trim();
          return prev.trim() ? prev : meta.title || '';
        });
        setCaptureAuthor((prev) => (prev.trim() ? prev : meta.author || ''));
        setCaptureThumb(meta.thumbnail_url || '');
        if (meta.snapshot_text && !(preserve?.quote && preserve.quote.trim())) {
          setCaptureSnapshot((prev) => (prev.trim() ? prev : meta.snapshot_text));
          if (meta.source_type === 'x') {
            setSnapshotOpen(true);
          }
        }
        if (meta.warning) {
          setUnfurlNotice(meta.warning);
          setUnfurlIsWarning(true);
        } else if (meta.unfurl_status === 'ok') {
          setUnfurlNotice(`Preview loaded from ${meta.domain}`);
          setUnfurlIsWarning(false);
        }
      } catch (err) {
        if (unfurlSeqRef.current !== seq) return;
        setUnfurlNotice(
          err instanceof Error ? err.message : 'Preview unavailable — you can still save manually.'
        );
        setUnfurlIsWarning(true);
      } finally {
        if (unfurlSeqRef.current === seq) {
          setUnfurling(false);
        }
      }
    },
    []
  );

  // Auto-unfurl debounced when URL changes in capture bar
  useEffect(() => {
    const normalized = normalizeInputUrl(captureUrl);
    if (!/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(normalized)) return;
    const timer = window.setTimeout(() => {
      void triggerUnfurl(normalized);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [captureUrl, triggerUnfurl]);

  // Handle Browser Clipper ?saveUrl=...&saveTitle=...&saveQuote=... prefill
  useEffect(() => {
    if (!clipPrefill || clipPrefill.seq === handledClipSeqRef.current) return;
    handledClipSeqRef.current = clipPrefill.seq;
    const cleanUrl = normalizeInputUrl(clipPrefill.url);
    setCaptureUrl(cleanUrl);
    setCaptureTitle(clipPrefill.title || '');
    setCaptureSnapshot(clipPrefill.quote || '');
    setCaptureNote('');
    setCaptureTags('');
    setCaptureAuthor('');
    setCaptureStatus('inbox');
    setComposerExpanded(true);
    setPrefillActive(true);
    if (clipPrefill.quote) {
      setSnapshotOpen(true);
    }
    lastUnfurledUrlRef.current = '';
    void triggerUnfurl(cleanUrl, {
      title: clipPrefill.title,
      quote: clipPrefill.quote,
    });
    window.requestAnimationFrame(() => {
      urlInputRef.current?.focus();
    });
    onConsumeClip?.();
  }, [clipPrefill, onConsumeClip, triggerUnfurl]);

  // Populate drawer fields from a ResourceItem
  const openDrawerWithItem = useCallback((item: ResourceItem) => {
    setSelectedId(item.id);
    setDrawerItem(item);
    setEditTitle(item.title);
    setEditUrl(item.url);
    setEditType(item.source_type);
    setEditAuthor(item.author);
    setEditCategoryId(item.category_id ? String(item.category_id) : '');
    setEditStatus(item.status);
    setEditTags(item.tags.join(', '));
    setEditNote(item.note);
    setEditSnapshot(item.snapshot_text);
    setDrawerEditingSnapshot(!item.snapshot_text);
    setConfirmDeleteId(null);
  }, []);

  // Handle jump from Cmd+K global search
  useEffect(() => {
    if (!jumpCommand || jumpCommand.seq === handledJumpSeqRef.current) return;
    handledJumpSeqRef.current = jumpCommand.seq;
    api<ResourceItem>(`/resources/${jumpCommand.resourceId}`)
      .then((item) => {
        setStatusFilter('all');
        setCategoryFilter('all');
        setSourceFilter('all');
        openDrawerWithItem(item);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => {
        onConsumeJump?.();
      });
  }, [jumpCommand, onConsumeJump, openDrawerWithItem]);

  // Escape closes modals / drawer / promote popover
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (clipperOpen) {
        setClipperOpen(false);
      } else if (manageCatsOpen) {
        setManageCatsOpen(false);
      } else if (promoteOpenId !== null) {
        setPromoteOpenId(null);
      } else if (selectedId !== null) {
        setSelectedId(null);
        setDrawerItem(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clipperOpen, manageCatsOpen, promoteOpenId, selectedId]);

  // Bookmarklet snippet (attach via ref to avoid React's javascript: URL warning)
  const bookmarkletCode = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3000';
    return `javascript:(()=>{const u=location.href,t=document.title,s=(window.getSelection?String(window.getSelection()):'').trim().slice(0,4000);window.open('${origin}/?saveUrl='+encodeURIComponent(u)+'&saveTitle='+encodeURIComponent(t)+'&saveQuote='+encodeURIComponent(s),'_blank');})();`;
  }, []);

  useEffect(() => {
    if (clipperOpen && clipperTab === 'desktop' && bookmarkletLinkRef.current) {
      bookmarkletLinkRef.current.setAttribute('href', bookmarkletCode);
    }
  }, [clipperOpen, clipperTab, bookmarkletCode]);

  useEffect(() => {
    if (!clipperOpen) return;
    let cancelled = false;
    api<MobileSetupInfo>('/mobile/setup-info')
      .then((info) => {
        if (!cancelled) setMobileSetup(info);
      })
      .catch(() => {
        // Degrade gracefully offline or if endpoint unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [clipperOpen]);

  const mobileLocalOrigin = mobileSetup?.local_origin_hint || 'http://127.0.0.1:3000';
  const tailscaleServeCmd = `tailscale serve --bg ${mobileLocalOrigin}`;
  const tailscaleHttpsUrl = useMemo(() => {
    if (mobileSetup?.tailscale_detected && mobileSetup.tailscale_hostname) {
      return `https://${mobileSetup.tailscale_hostname}`;
    }
    if (
      typeof window !== 'undefined' &&
      /^https:\/\/[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.ts\.net(?::\d+)?$/i.test(
        window.location.origin
      )
    ) {
      return window.location.origin;
    }
    return 'https://<mac-name>.<tailnet>.ts.net';
  }, [mobileSetup]);

  const shortcutCaptureUrl = `${tailscaleHttpsUrl}${
    mobileSetup?.capture_endpoint || '/api/resources/quick-capture'
  }`;

  const shortcutJsonTemplate = useMemo(
    () =>
      JSON.stringify(
        {
          url: '<Shortcut Input>',
          note: '',
          category_name: 'General',
        },
        null,
        2
      ),
    []
  );

  function copyMobileSnippet(field: string, value: string, toastMessage: string) {
    void navigator.clipboard?.writeText(value);
    setCopiedMobileField(field);
    showToast(toastMessage);
  }

  function resetCaptureBar() {
    setCaptureUrl('');
    setCaptureTitle('');
    setCaptureType('article');
    setCaptureAuthor('');
    setCaptureTags('');
    setCaptureNote('');
    setCaptureSnapshot('');
    setCaptureThumb('');
    setCaptureStatus('inbox');
    setComposerExpanded(false);
    setSnapshotOpen(false);
    setUnfurlNotice('');
    setUnfurlIsWarning(false);
    setPrefillActive(false);
    lastUnfurledUrlRef.current = '';
    if (categoryFilter !== 'all' && /^\d+$/.test(categoryFilter)) {
      setCaptureCategoryId(categoryFilter);
    } else if (generalCategoryId) {
      setCaptureCategoryId(generalCategoryId);
    }
  }

  async function handleSaveResource(e: React.FormEvent) {
    e.preventDefault();
    const normalized = normalizeInputUrl(captureUrl);
    if (!normalized) {
      setError('Paste an http:// or https:// URL to save.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const catId = captureCategoryId ? Number(captureCategoryId) : undefined;
      const created = await api<ResourceItem>('/resources', 'POST', {
        url: normalized,
        title: captureTitle.trim(),
        source_type: composerExpanded || captureTitle.trim() ? captureType : undefined,
        author: captureAuthor.trim(),
        thumbnail_url: captureThumb.trim(),
        category_id: catId,
        tags: parseTagsString(captureTags),
        status: captureStatus,
        note: captureNote.trim(),
        snapshot_text: captureSnapshot.trim(),
      });
      resetCaptureBar();
      if (statusFilter !== 'all' && statusFilter !== created.status) {
        setStatusFilter(created.status);
      } else {
        await loadResources();
      }
      showToast(
        created.status === 'reference'
          ? 'Saved straight to Reference'
          : 'Saved to Resources Inbox'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleQuickStatus(item: ResourceItem, nextStatus: ResourceStatus) {
    try {
      const updated = await api<ResourceItem>(`/resources/${item.id}`, 'PATCH', {
        status: nextStatus,
      });
      if (drawerItem?.id === updated.id) {
        setDrawerItem(updated);
        setEditStatus(updated.status);
      }
      await loadResources();
      const label =
        nextStatus === 'reference'
          ? 'Saved to Reference'
          : nextStatus === 'archived'
            ? 'Archived resource'
            : 'Moved to Inbox';
      showToast(label);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSaveDrawer(e: React.FormEvent) {
    e.preventDefault();
    if (!drawerItem) return;
    setDrawerSaving(true);
    setError('');
    try {
      const updated = await api<ResourceItem>(`/resources/${drawerItem.id}`, 'PATCH', {
        title: editTitle.trim(),
        url: normalizeInputUrl(editUrl),
        source_type: editType,
        author: editAuthor.trim(),
        category_id: editCategoryId ? Number(editCategoryId) : undefined,
        status: editStatus,
        tags: parseTagsString(editTags),
        note: editNote.trim(),
        snapshot_text: editSnapshot.trim(),
      });
      openDrawerWithItem(updated);
      setDrawerEditingSnapshot(false);
      await loadResources();
      showToast('Resource updated');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDrawerSaving(false);
    }
  }

  async function handleDeleteResource(id: number) {
    try {
      await api(`/resources/${id}`, 'DELETE');
      if (selectedId === id) {
        setSelectedId(null);
        setDrawerItem(null);
      }
      setConfirmDeleteId(null);
      await loadResources();
      showToast('Resource deleted');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handlePromoteToLearning(resource: ResourceItem) {
    const pid = Number(selectedPathId || learningPaths[0]?.id);
    if (!pid) {
      setError('No Continuous Learning path found.');
      return;
    }
    setPromoting(true);
    setError('');
    try {
      const res = await api<{
        resource: ResourceItem;
        promoted: { target: 'learning'; id: number; path_id: number; path_title: string };
      }>(`/resources/${resource.id}/promote/learning`, 'POST', {
        path_id: pid,
        kind: selectedLearningKind || undefined,
      });
      if (drawerItem?.id === resource.id) {
        setDrawerItem(res.resource);
      }
      setPromoteOpenId(null);
      setPromoteMode('menu');
      await loadResources();
      showToast(`Added to ${res.promoted.path_title}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPromoting(false);
    }
  }

  async function handlePromoteToLab(
    resource: ResourceItem,
    kind: 'idea' | 'experiment' = 'idea'
  ) {
    setPromoting(true);
    setError('');
    try {
      const res = await api<{
        resource: ResourceItem;
        promoted: { target: 'lab'; id: number };
      }>(`/resources/${resource.id}/promote/lab`, 'POST', { kind });
      if (drawerItem?.id === resource.id) {
        setDrawerItem(res.resource);
      }
      setPromoteOpenId(null);
      setPromoteMode('menu');
      await loadResources();
      showToast(`Promoted to Lab (${kind})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPromoting(false);
    }
  }

  async function handlePromoteToSpark(resource: ResourceItem) {
    setPromoting(true);
    setError('');
    try {
      const res = await api<{
        resource: ResourceItem;
        promoted: { target: 'spark'; id: number };
      }>(`/resources/${resource.id}/promote/spark`, 'POST', {});
      if (drawerItem?.id === resource.id) {
        setDrawerItem(res.resource);
      }
      setPromoteOpenId(null);
      setPromoteMode('menu');
      await loadResources();
      showToast('Promoted to Reading & Ideas Sparks');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPromoting(false);
    }
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setCatSaving(true);
    setError('');
    try {
      await api<ResourceCategory>('/resources/categories', 'POST', {
        name: newCatName.trim(),
        color: newCatColor,
      });
      setNewCatName('');
      await loadResources();
      showToast('Category added');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCatSaving(false);
    }
  }

  async function handleRenameCategory(cat: ResourceCategory) {
    const next = renameCatDraft.trim();
    if (!next || next === cat.name) {
      setRenamingCatId(null);
      return;
    }
    try {
      await api(`/resources/categories/${cat.id}`, 'PATCH', { name: next });
      setRenamingCatId(null);
      await loadResources();
      showToast('Category renamed');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleUpdateCategoryColor(cat: ResourceCategory, color: PaletteColor) {
    try {
      await api(`/resources/categories/${cat.id}`, 'PATCH', { color });
      await loadResources();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDeleteCategory(cat: ResourceCategory) {
    try {
      const res = await api<{ reassigned_count: number }>(
        `/resources/categories/${cat.id}`,
        'DELETE'
      );
      if (categoryFilter === String(cat.id)) {
        setCategoryFilter('all');
      }
      await loadResources();
      showToast(
        res.reassigned_count > 0
          ? `Deleted "${cat.name}" — moved ${res.reassigned_count} item(s) to General`
          : `Deleted "${cat.name}"`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function handleJumpToPromotion(promo: PromotedTarget) {
    if (promo.target === 'learning' && onJumpToLearning && promo.path_id) {
      onJumpToLearning(promo.path_id, promo.target_id);
    } else if (promo.target === 'lab' && onJumpToLab) {
      onJumpToLab(promo.target_id);
    } else if (promo.target === 'spark' && onJumpToSpark) {
      onJumpToSpark(promo.target_id);
    }
  }

  return (
    <main className="res-root">
      <div className="res-stack">
        {/* Header */}
        <header className="res-header">
          <div>
            <div className="res-title-row">
              <h1 className="res-title">Resources</h1>
              <span
                className={`res-inbox-pill${counts.inbox === 0 ? ' is-clear' : ''}`}
                data-testid="resources-inbox-badge"
              >
                <Inbox size={13} aria-hidden="true" />
                {counts.inbox === 0 ? 'Inbox clear' : `${counts.inbox} in Inbox`}
              </span>
            </div>
            <p className="res-subtitle">
              Capture X posts, articles, repos, papers, and tools locally — keep snapshots forever
              and promote the keepers.
            </p>
          </div>
          <div className="res-header-actions">
            <button
              type="button"
              className="res-btn res-btn-surface res-btn-sm"
              onClick={() => {
                setClipperCopied(false);
                setCopiedMobileField('');
                setClipperHint('');
                setClipperTab('desktop');
                setClipperOpen(true);
              }}
            >
              <Bookmark size={14} aria-hidden="true" />
              Browser Clipper
            </button>
            <button
              type="button"
              className="res-btn res-btn-ghost res-btn-sm"
              onClick={() => setManageCatsOpen(true)}
            >
              <FolderCog size={14} aria-hidden="true" />
              Categories
            </button>
          </div>
        </header>

        {error && (
          <div role="alert" className="res-alert">
            {error}
          </div>
        )}

        {/* Quick-Paste Capture Bar */}
        <form
          className={`res-capture-card${prefillActive ? ' is-prefilled' : ''}`}
          onSubmit={handleSaveResource}
          aria-label="Quick capture resource"
        >
          <div className="res-capture-top">
            <div className="res-url-input-wrap">
              <Link2 size={15} className="res-url-icon" aria-hidden="true" />
              <input
                ref={urlInputRef}
                type="text"
                aria-label="Resource URL"
                className={`res-input res-url-input${unfurling ? ' is-unfurling' : ''}`}
                placeholder="Paste any link — x.com post, article, GitHub repo, paper, video…"
                value={captureUrl}
                onChange={(e) => {
                  setCaptureUrl(e.target.value);
                  if (e.target.value.trim() && !composerExpanded) {
                    setComposerExpanded(true);
                  }
                }}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData('text').trim();
                  if (pasted) {
                    setComposerExpanded(true);
                    window.setTimeout(() => void triggerUnfurl(pasted), 40);
                  }
                }}
              />
              {unfurling && (
                <span className="res-unfurl-badge" aria-live="polite">
                  <Loader2 size={12} className="res-spin" aria-hidden="true" />
                  Previewing
                </span>
              )}
            </div>

            {!composerExpanded ? (
              <>
                <button
                  type="button"
                  className="res-btn res-btn-ghost res-btn-sm"
                  onClick={() => setComposerExpanded(true)}
                >
                  Details
                </button>
                <button
                  type="submit"
                  className="res-btn res-btn-forest"
                  disabled={saving || !captureUrl.trim()}
                >
                  <Plus size={15} aria-hidden="true" />
                  Save Resource
                </button>
              </>
            ) : (
              <button
                type="submit"
                className="res-btn res-btn-forest"
                disabled={saving || !captureUrl.trim()}
              >
                <Plus size={15} aria-hidden="true" />
                {saving ? 'Saving…' : 'Save Resource'}
              </button>
            )}
          </div>

          {unfurlNotice && (
            <div className={`res-capture-notice${unfurlIsWarning ? ' is-warn' : ''}`}>
              {unfurlNotice}
            </div>
          )}

          {composerExpanded && (
            <div className="res-capture-fields">
              <div className="res-grid-composer">
                <div>
                  <label className="res-field-label" htmlFor="res-cap-title">
                    Title
                  </label>
                  <input
                    id="res-cap-title"
                    type="text"
                    className="res-input"
                    placeholder="Auto-filled from link, or write your own"
                    value={captureTitle}
                    onChange={(e) => setCaptureTitle(e.target.value)}
                  />
                </div>
                <div>
                  <label className="res-field-label" htmlFor="res-cap-category">
                    Category
                  </label>
                  <select
                    id="res-cap-category"
                    className="res-select"
                    value={captureCategoryId}
                    onChange={(e) => setCaptureCategoryId(e.target.value)}
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={String(cat.id)}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="res-field-label" htmlFor="res-cap-type">
                    Source Type
                  </label>
                  <select
                    id="res-cap-type"
                    className="res-select"
                    value={captureType}
                    onChange={(e) => setCaptureType(e.target.value as ResourceSourceType)}
                  >
                    {SOURCE_TYPES.map((st) => (
                      <option key={st.key} value={st.key}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="res-grid-2">
                <div>
                  <label className="res-field-label" htmlFor="res-cap-author">
                    Author / @handle
                  </label>
                  <input
                    id="res-cap-author"
                    type="text"
                    className="res-input"
                    placeholder="@karpathy or author name"
                    value={captureAuthor}
                    onChange={(e) => setCaptureAuthor(e.target.value)}
                  />
                </div>
                <div>
                  <label className="res-field-label" htmlFor="res-cap-tags">
                    Tags (comma-separated)
                  </label>
                  <input
                    id="res-cap-tags"
                    type="text"
                    className="res-input"
                    placeholder="llm, systems, thread"
                    value={captureTags}
                    onChange={(e) => setCaptureTags(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="res-field-label" htmlFor="res-cap-note">
                  Why I saved this
                </label>
                <input
                  id="res-cap-note"
                  type="text"
                  className="res-input"
                  placeholder="1-line context so future you knows why this matters"
                  value={captureNote}
                  onChange={(e) => setCaptureNote(e.target.value)}
                />
              </div>

              <div>
                <button
                  type="button"
                  className="res-snapshot-toggle"
                  onClick={() => setSnapshotOpen((prev) => !prev)}
                  aria-expanded={snapshotOpen}
                >
                  <FileText size={14} aria-hidden="true" />
                  {snapshotOpen
                    ? 'Hide local snapshot'
                    : captureSnapshot.trim()
                      ? 'Edit local snapshot (captured)'
                      : 'Paste thread / local snapshot'}
                  {snapshotOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {snapshotOpen && (
                  <div style={{ marginTop: 8 }}>
                    <textarea
                      aria-label="Local snapshot text"
                      rows={4}
                      className="res-textarea"
                      placeholder="Paste the X thread, key quote, or article excerpt to keep locally forever in SQLite…"
                      value={captureSnapshot}
                      onChange={(e) => setCaptureSnapshot(e.target.value)}
                    />
                  </div>
                )}
              </div>

              <div className="res-capture-footer">
                <div className="res-card-actions">
                  <button
                    type="button"
                    className={`res-btn res-btn-xs ${captureStatus === 'inbox' ? 'res-btn-primary' : 'res-btn-ghost'}`}
                    onClick={() => setCaptureStatus('inbox')}
                  >
                    Save to Inbox
                  </button>
                  <button
                    type="button"
                    className={`res-btn res-btn-xs ${captureStatus === 'reference' ? 'res-btn-sage' : 'res-btn-ghost'}`}
                    onClick={() => setCaptureStatus('reference')}
                  >
                    Save straight to Reference
                  </button>
                </div>
                <button
                  type="button"
                  className="res-btn res-btn-ghost res-btn-xs"
                  onClick={resetCaptureBar}
                >
                  Clear
                </button>
              </div>
            </div>
          )}
        </form>

        {/* Triage Controls & Category Pills */}
        <section className="res-controls-stack" aria-label="Filter resources">
          <div className="res-toolbar">
            <div className="res-status-tabs" role="tablist" aria-label="Resource status">
              {(
                [
                  { key: 'inbox', label: 'Inbox', count: counts.inbox },
                  { key: 'reference', label: 'Reference', count: counts.reference },
                  { key: 'archived', label: 'Archived', count: counts.archived },
                  { key: 'all', label: 'All', count: counts.all },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.key}
                  className={`res-status-tab${statusFilter === tab.key ? ' is-active' : ''}`}
                  onClick={() => setStatusFilter(tab.key)}
                >
                  <span>{tab.label}</span>
                  <span className="res-tab-count">{tab.count}</span>
                </button>
              ))}
            </div>

            <div className="res-filter-right">
              <select
                aria-label="Filter by source type"
                className="res-select res-type-select"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
              >
                <option value="all">All types</option>
                {SOURCE_TYPES.map((st) => (
                  <option key={st.key} value={st.key}>
                    {st.label}
                  </option>
                ))}
              </select>

              <div className="res-search-wrap">
                <Search size={14} className="res-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search saved resources"
                  className="res-input res-search-input"
                  placeholder="Search links, notes, snapshots…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="res-category-bar" role="group" aria-label="Filter by category">
            <button
              type="button"
              className={`res-cat-pill${categoryFilter === 'all' ? ' is-active' : ''}`}
              onClick={() => setCategoryFilter('all')}
            >
              <span>All Categories</span>
              <span className="res-cat-count">{counts.all}</span>
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`res-cat-pill${categoryFilter === String(cat.id) ? ' is-active' : ''}`}
                onClick={() => setCategoryFilter(String(cat.id))}
              >
                <span className={`res-dot color-${cat.color}`} aria-hidden="true" />
                <span>{cat.name}</span>
                {cat.item_count > 0 && <span className="res-cat-count">{cat.item_count}</span>}
              </button>
            ))}
            <button
              type="button"
              className="res-cat-pill res-cat-add"
              onClick={() => setManageCatsOpen(true)}
            >
              <Plus size={13} aria-hidden="true" />
              <span>Category</span>
            </button>
          </div>
        </section>

        {/* Resource Cards */}
        {loading ? (
          <div className="res-empty">
            <p>Loading your Resources library…</p>
          </div>
        ) : items.length === 0 ? (
          <div className="res-empty">
            <h3>
              {searchQuery.trim() || categoryFilter !== 'all' || sourceFilter !== 'all'
                ? 'No resources match these filters'
                : statusFilter === 'inbox'
                  ? 'Your Inbox is calm and clear'
                  : `No ${statusFilter} resources yet`}
            </h3>
            <p>
              {statusFilter === 'inbox' && !searchQuery.trim()
                ? 'Paste an X thread, paper, GitHub repo, or article above — or use the Browser Clipper from any tab.'
                : 'Try switching status tabs or clearing a filter to browse your full library.'}
            </p>
            {(searchQuery.trim() || categoryFilter !== 'all' || sourceFilter !== 'all') && (
              <button
                type="button"
                className="res-btn res-btn-surface res-btn-sm"
                onClick={() => {
                  setSearchQuery('');
                  setCategoryFilter('all');
                  setSourceFilter('all');
                }}
              >
                Reset filters
              </button>
            )}
          </div>
        ) : (
          <section className="res-grid" aria-label="Saved resources">
            {items.map((item) => {
              const isPromoteOpen = promoteOpenId === item.id;
              return (
                <article key={item.id} className="res-card" data-resource-id={item.id}>
                  <div className="res-card-top">
                    <div className="res-card-meta">
                      <span className={`res-source-badge type-${item.source_type}`}>
                        {SOURCE_SHORT[item.source_type]}
                      </span>
                      <span className="res-cat-tag">
                        <span
                          className={`res-dot color-${item.category_color}`}
                          aria-hidden="true"
                        />
                        {item.category_name}
                      </span>
                      {(item.author || item.domain) && (
                        <>
                          <span className="res-meta-sep" aria-hidden="true">
                            ·
                          </span>
                          <span className="res-domain">
                            {item.author && item.domain && item.author !== item.domain
                              ? `${item.author} · ${item.domain}`
                              : item.author || item.domain}
                          </span>
                        </>
                      )}
                      {statusFilter === 'all' && (
                        <span className={`res-status-chip is-${item.status}`}>{item.status}</span>
                      )}
                    </div>

                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="res-card-title"
                    >
                      <span>{item.title}</span>
                      <ArrowUpRight size={15} className="res-ext-icon" aria-hidden="true" />
                    </a>

                    {item.note && <p className="res-card-note">{item.note}</p>}

                    {item.snapshot_text && (
                      <button
                        type="button"
                        className="res-snapshot-preview"
                        onClick={() => openDrawerWithItem(item)}
                      >
                        <span className="res-snapshot-label">
                          <FileText size={12} aria-hidden="true" />
                          Local Snapshot · Open Reader
                        </span>
                        <span className="res-snapshot-excerpt">{item.snapshot_text}</span>
                      </button>
                    )}

                    {(item.tags.length > 0 || item.promoted_targets.length > 0) && (
                      <div className="res-chips-row">
                        {item.tags.map((tag) => (
                          <span key={tag} className="res-tag-chip">
                            #{tag}
                          </span>
                        ))}
                        {item.promoted_targets.map((promo, idx) => (
                          <button
                            key={`${promo.target}-${promo.target_id}-${idx}`}
                            type="button"
                            className="res-promo-chip"
                            onClick={() => handleJumpToPromotion(promo)}
                            title={`Open in ${promo.label}`}
                          >
                            <Check size={11} aria-hidden="true" />
                            <span>
                              {promo.target === 'learning'
                                ? `Learning · ${promo.label}`
                                : promo.target === 'lab'
                                  ? 'In Lab'
                                  : 'In Sparks'}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="res-card-footer">
                    <div className="res-card-actions">
                      {item.status === 'inbox' && (
                        <>
                          <button
                            type="button"
                            className="res-btn res-btn-sage res-btn-xs"
                            onClick={() => void handleQuickStatus(item, 'reference')}
                          >
                            <BookMarked size={12} aria-hidden="true" />
                            Save to Reference
                          </button>
                          <button
                            type="button"
                            className="res-btn res-btn-ghost res-btn-xs"
                            onClick={() => void handleQuickStatus(item, 'archived')}
                          >
                            <Archive size={12} aria-hidden="true" />
                            Archive
                          </button>
                        </>
                      )}
                      {item.status === 'reference' && (
                        <>
                          <button
                            type="button"
                            className="res-btn res-btn-ghost res-btn-xs"
                            onClick={() => void handleQuickStatus(item, 'inbox')}
                          >
                            <Inbox size={12} aria-hidden="true" />
                            Inbox
                          </button>
                          <button
                            type="button"
                            className="res-btn res-btn-ghost res-btn-xs"
                            onClick={() => void handleQuickStatus(item, 'archived')}
                          >
                            <Archive size={12} aria-hidden="true" />
                            Archive
                          </button>
                        </>
                      )}
                      {item.status === 'archived' && (
                        <button
                          type="button"
                          className="res-btn res-btn-sage res-btn-xs"
                          onClick={() => void handleQuickStatus(item, 'reference')}
                        >
                          <RotateCcw size={12} aria-hidden="true" />
                          Restore
                        </button>
                      )}
                    </div>

                    <div className="res-card-actions">
                      <button
                        type="button"
                        className="res-btn res-btn-ghost res-btn-xs"
                        onClick={() => openDrawerWithItem(item)}
                      >
                        Details
                      </button>

                      <div className="res-promote-wrap">
                        <button
                          type="button"
                          className="res-btn res-btn-surface res-btn-xs"
                          aria-expanded={isPromoteOpen}
                          aria-haspopup="menu"
                          onClick={() => {
                            if (isPromoteOpen) {
                              setPromoteOpenId(null);
                              setPromoteMode('menu');
                            } else {
                              setPromoteOpenId(item.id);
                              setPromoteMode('menu');
                              setSelectedLearningKind('');
                              void loadLearningPaths();
                            }
                          }}
                        >
                          <Send size={12} aria-hidden="true" />
                          Promote
                        </button>

                        {isPromoteOpen && (
                          <div
                            className="res-promote-menu"
                            role="menu"
                            aria-label={`Promote ${item.title}`}
                          >
                            <div className="res-promote-menu-title">Promote resource to…</div>

                            {promoteMode === 'learning' ? (
                              <div className="res-promote-subpanel">
                                <label
                                  className="res-field-label"
                                  htmlFor={`res-path-${item.id}`}
                                >
                                  Learning Path
                                </label>
                                <select
                                  id={`res-path-${item.id}`}
                                  className="res-select is-paper"
                                  value={selectedPathId}
                                  onChange={(e) => setSelectedPathId(e.target.value)}
                                >
                                  {learningPaths.map((p) => (
                                    <option key={p.id} value={String(p.id)}>
                                      {p.title}
                                    </option>
                                  ))}
                                </select>
                                <label
                                  className="res-field-label"
                                  htmlFor={`res-lkind-${item.id}`}
                                >
                                  Task Kind (optional)
                                </label>
                                <select
                                  id={`res-lkind-${item.id}`}
                                  className="res-select is-paper"
                                  value={selectedLearningKind}
                                  onChange={(e) => setSelectedLearningKind(e.target.value)}
                                >
                                  <option value="">Auto-detect</option>
                                  {LEARNING_KINDS.map((k) => (
                                    <option key={k} value={k}>
                                      {k}
                                    </option>
                                  ))}
                                </select>
                                <div className="res-card-actions" style={{ justifyContent: 'flex-end' }}>
                                  <button
                                    type="button"
                                    className="res-btn res-btn-ghost res-btn-xs"
                                    onClick={() => setPromoteMode('menu')}
                                  >
                                    Back
                                  </button>
                                  <button
                                    type="button"
                                    className="res-btn res-btn-primary res-btn-xs"
                                    disabled={promoting || !learningPaths.length}
                                    onClick={() => void handlePromoteToLearning(item)}
                                  >
                                    {promoting ? 'Adding…' : 'Add to Path'}
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="res-promote-option"
                                  onClick={() => setPromoteMode('learning')}
                                >
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                    <GraduationCap size={14} />
                                    Continuous Learning
                                  </span>
                                  <ChevronDown size={13} />
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="res-promote-option"
                                  disabled={promoting}
                                  onClick={() => void handlePromoteToLab(item, 'idea')}
                                >
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                    <FlaskConical size={14} />
                                    Lab (Project / Idea)
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="res-promote-option"
                                  disabled={promoting}
                                  onClick={() => void handlePromoteToSpark(item)}
                                >
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                                    <Sparkles size={14} />
                                    Sparks (Reading & Ideas)
                                  </span>
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </div>

      {/* Detail / Edit / Reader Slide-Over Drawer */}
      {drawerItem && (
        <div
          className="res-backdrop is-drawer"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setSelectedId(null);
              setDrawerItem(null);
            }
          }}
        >
          <div
            className="res-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={`Resource details: ${drawerItem.title}`}
          >
            <div className="res-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span className={`res-source-badge type-${drawerItem.source_type}`}>
                  {SOURCE_SHORT[drawerItem.source_type]}
                </span>
                <a
                  href={drawerItem.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="res-btn res-btn-ghost res-btn-xs"
                >
                  Open Link
                  <ArrowUpRight size={12} aria-hidden="true" />
                </a>
              </div>
              <button
                type="button"
                className="res-icon-btn"
                aria-label="Close details drawer"
                onClick={() => {
                  setSelectedId(null);
                  setDrawerItem(null);
                }}
              >
                <X size={18} />
              </button>
            </div>

            <form
              onSubmit={handleSaveDrawer}
              style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <div>
                <label className="res-field-label" htmlFor="res-edit-title">
                  Title
                </label>
                <input
                  id="res-edit-title"
                  type="text"
                  className="res-input"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  required
                />
              </div>

              <div>
                <label className="res-field-label" htmlFor="res-edit-url">
                  URL
                </label>
                <input
                  id="res-edit-url"
                  type="text"
                  className="res-input"
                  value={editUrl}
                  onChange={(e) => setEditUrl(e.target.value)}
                  required
                />
              </div>

              <div className="res-grid-2">
                <div>
                  <label className="res-field-label" htmlFor="res-edit-category">
                    Category
                  </label>
                  <select
                    id="res-edit-category"
                    className="res-select"
                    value={editCategoryId}
                    onChange={(e) => setEditCategoryId(e.target.value)}
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={String(cat.id)}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="res-field-label" htmlFor="res-edit-status">
                    Triage Status
                  </label>
                  <select
                    id="res-edit-status"
                    className="res-select"
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as ResourceStatus)}
                  >
                    <option value="inbox">Inbox</option>
                    <option value="reference">Reference</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>
              </div>

              <div className="res-grid-2">
                <div>
                  <label className="res-field-label" htmlFor="res-edit-type">
                    Source Type
                  </label>
                  <select
                    id="res-edit-type"
                    className="res-select"
                    value={editType}
                    onChange={(e) => setEditType(e.target.value as ResourceSourceType)}
                  >
                    {SOURCE_TYPES.map((st) => (
                      <option key={st.key} value={st.key}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="res-field-label" htmlFor="res-edit-author">
                    Author / @handle
                  </label>
                  <input
                    id="res-edit-author"
                    type="text"
                    className="res-input"
                    value={editAuthor}
                    onChange={(e) => setEditAuthor(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="res-field-label" htmlFor="res-edit-tags">
                  Tags (comma-separated)
                </label>
                <input
                  id="res-edit-tags"
                  type="text"
                  className="res-input"
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                />
              </div>

              <div>
                <label className="res-field-label" htmlFor="res-edit-note">
                  Why I saved this
                </label>
                <textarea
                  id="res-edit-note"
                  rows={2}
                  className="res-textarea"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                />
              </div>

              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 6,
                  }}
                >
                  <label className="res-field-label" htmlFor="res-edit-snapshot" style={{ margin: 0 }}>
                    Local Snapshot (saved forever in SQLite)
                  </label>
                  <div className="res-card-actions">
                    {editSnapshot.trim() && (
                      <button
                        type="button"
                        className="res-btn res-btn-ghost res-btn-xs"
                        onClick={() => {
                          void navigator.clipboard?.writeText(editSnapshot);
                          showToast('Snapshot copied');
                        }}
                      >
                        <Copy size={12} aria-hidden="true" />
                        Copy
                      </button>
                    )}
                    {editSnapshot.trim() && (
                      <button
                        type="button"
                        className="res-btn res-btn-ghost res-btn-xs"
                        onClick={() => setDrawerEditingSnapshot((v) => !v)}
                      >
                        {drawerEditingSnapshot ? 'Reader View' : 'Edit Snapshot'}
                      </button>
                    )}
                  </div>
                </div>
                {!drawerEditingSnapshot && editSnapshot.trim() ? (
                  <div className="res-snapshot-reader" data-testid="drawer-snapshot-reader">
                    {editSnapshot}
                  </div>
                ) : (
                  <textarea
                    id="res-edit-snapshot"
                    rows={7}
                    className="res-textarea"
                    placeholder="Paste thread text, quotes, or key excerpts so they survive link rot…"
                    value={editSnapshot}
                    onChange={(e) => setEditSnapshot(e.target.value)}
                  />
                )}
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  paddingTop: 6,
                }}
              >
                {confirmDeleteId === drawerItem.id ? (
                  <div className="res-card-actions">
                    <button
                      type="button"
                      className="res-btn res-btn-danger-solid res-btn-sm"
                      onClick={() => void handleDeleteResource(drawerItem.id)}
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      className="res-btn res-btn-ghost res-btn-sm"
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="res-btn res-btn-danger res-btn-sm"
                    onClick={() => setConfirmDeleteId(drawerItem.id)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    Delete
                  </button>
                )}

                <button
                  type="submit"
                  className="res-btn res-btn-forest"
                  disabled={drawerSaving}
                >
                  {drawerSaving ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </form>

            {/* Promotion History & Quick Promote */}
            <div className="res-section-box">
              <div className="res-section-title">Promote & Connections</div>
              {drawerItem.promoted_targets.length > 0 ? (
                <div className="res-chips-row">
                  {drawerItem.promoted_targets.map((promo, idx) => (
                    <button
                      key={`${promo.target}-${promo.target_id}-${idx}`}
                      type="button"
                      className="res-promo-chip"
                      onClick={() => {
                        setSelectedId(null);
                        setDrawerItem(null);
                        handleJumpToPromotion(promo);
                      }}
                    >
                      <Check size={11} aria-hidden="true" />
                      <span>
                        {promo.target === 'learning'
                          ? `Open in ${promo.label}`
                          : promo.target === 'lab'
                            ? 'Open in Lab'
                            : 'Open in Reading & Ideas'}
                      </span>
                      <ArrowUpRight size={11} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              ) : (
                <p style={{ fontSize: 13, color: 'var(--studio-ink-secondary)' }}>
                  Not promoted yet. Turn this into a study task, Lab idea, or Commonplace Spark.
                </p>
              )}

              <div className="res-card-actions" style={{ marginTop: 4 }}>
                <button
                  type="button"
                  className="res-btn res-btn-surface res-btn-xs"
                  disabled={promoting || !learningPaths.length}
                  onClick={() => void handlePromoteToLearning(drawerItem)}
                >
                  <GraduationCap size={13} aria-hidden="true" />
                  → Continuous Learning
                </button>
                <button
                  type="button"
                  className="res-btn res-btn-surface res-btn-xs"
                  disabled={promoting}
                  onClick={() => void handlePromoteToLab(drawerItem, 'idea')}
                >
                  <FlaskConical size={13} aria-hidden="true" />
                  → Lab
                </button>
                <button
                  type="button"
                  className="res-btn res-btn-surface res-btn-xs"
                  disabled={promoting}
                  onClick={() => void handlePromoteToSpark(drawerItem)}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  → Sparks
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 1-Click Browser Clipper & iPhone PWA / Share Sheet Modal */}
      {clipperOpen && (
        <div
          className="res-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setClipperOpen(false);
          }}
        >
          <div
            className="res-modal is-wide"
            role="dialog"
            aria-modal="true"
            aria-label="Browser Clipper Bookmarklet"
          >
            <div className="res-modal-header">
              <h2 className="res-modal-title">
                <Bookmark size={18} aria-hidden="true" />
                Capture &amp; Mobile Setup
              </h2>
              <button
                type="button"
                className="res-icon-btn"
                aria-label="Close Browser Clipper modal"
                onClick={() => setClipperOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div
              className="res-modal-tabs"
              role="tablist"
              aria-label="Capture setup options"
            >
              <button
                type="button"
                role="tab"
                aria-selected={clipperTab === 'desktop'}
                className={`res-modal-tab${clipperTab === 'desktop' ? ' is-active' : ''}`}
                onClick={() => setClipperTab('desktop')}
              >
                <Bookmark size={14} aria-hidden="true" />
                Desktop Bookmarklet
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={clipperTab === 'mobile'}
                className={`res-modal-tab${clipperTab === 'mobile' ? ' is-active' : ''}`}
                onClick={() => setClipperTab('mobile')}
              >
                <Smartphone size={14} aria-hidden="true" />
                iPhone PWA &amp; Share Sheet
              </button>
            </div>

            {clipperTab === 'desktop' ? (
              <div
                role="tabpanel"
                aria-label="Desktop Bookmarklet"
                style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
              >
                <p
                  style={{
                    fontSize: 13.5,
                    color: 'var(--studio-ink-secondary)',
                    lineHeight: 1.55,
                  }}
                >
                  Drag the button below into your Safari or Chrome Bookmarks Bar. Whenever you’re
                  reading an X post, article, paper, or GitHub repo, highlight any passage
                  (optional) and click it to capture directly into Personal OS.
                </p>

                <div className="res-bookmarklet-stage">
                  <a
                    ref={bookmarkletLinkRef}
                    className="res-bookmarklet-pill"
                    draggable
                    onClick={(e) => {
                      e.preventDefault();
                      setClipperHint(
                        'Drag this button onto your browser’s Bookmarks Bar (or use Copy Code below).'
                      );
                    }}
                  >
                    <Bookmark size={15} aria-hidden="true" />
                    Save to Personal OS
                  </a>
                  <span style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                    {clipperHint ||
                      'Drag to your Bookmarks Bar — works in Safari, Chrome, Arc & Firefox'}
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span className="res-field-label" style={{ margin: 0 }}>
                      Manual Bookmarklet URL (Fallback)
                    </span>
                    <button
                      type="button"
                      className="res-btn res-btn-surface res-btn-xs"
                      onClick={() => {
                        void navigator.clipboard?.writeText(bookmarkletCode);
                        setClipperCopied(true);
                        showToast('Bookmarklet code copied');
                      }}
                    >
                      {clipperCopied ? <Check size={12} /> : <Copy size={12} />}
                      {clipperCopied ? 'Copied!' : 'Copy Code'}
                    </button>
                  </div>
                  <div className="res-code-box" data-testid="bookmarklet-code">
                    {bookmarkletCode}
                  </div>
                </div>
              </div>
            ) : (
              <div
                role="tabpanel"
                aria-label="iPhone PWA & Share Sheet"
                data-testid="mobile-ios-setup-panel"
                className="res-mobile-setup"
              >
                <div
                  className={`res-setup-banner${
                    mobileSetup?.tailscale_detected ? ' is-detected' : ''
                  }`}
                  data-testid="tailscale-status-banner"
                >
                  <Shield size={16} aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {mobileSetup?.tailscale_detected && mobileSetup.tailscale_hostname
                        ? `Tailscale detected · ${mobileSetup.tailscale_hostname}`
                        : 'Private Tailscale HTTPS · Zero public internet exposure'}
                    </div>
                    <div style={{ fontSize: 12, opacity: 0.88, marginTop: 2 }}>
                      Personal OS stays bound to <code>127.0.0.1</code> on your Mac (keep your Mac
                      awake while browsing from iPhone).
                    </div>
                  </div>
                </div>

                {/* Step 1: Tailscale Serve */}
                <div className="res-setup-step">
                  <div className="res-setup-step-head">
                    <span className="res-setup-num">1</span>
                    <strong>Enable Private Tailscale HTTPS on Your Mac</strong>
                  </div>
                  <p className="res-setup-copy">
                    Run once in Terminal to proxy your local Vite server over WireGuard-only HTTPS
                    (never public <code>funnel</code>):
                  </p>
                  <div className="res-code-header">
                    <span className="res-field-label" style={{ margin: 0 }}>
                      Mac Terminal Command
                    </span>
                    <button
                      type="button"
                      className="res-btn res-btn-surface res-btn-xs"
                      onClick={() =>
                        copyMobileSnippet(
                          'cmd',
                          tailscaleServeCmd,
                          'Tailscale command copied'
                        )
                      }
                    >
                      {copiedMobileField === 'cmd' ? <Check size={12} /> : <Copy size={12} />}
                      {copiedMobileField === 'cmd' ? 'Copied!' : 'Copy Command'}
                    </button>
                  </div>
                  <div className="res-code-box" data-testid="tailscale-serve-cmd">
                    {tailscaleServeCmd}
                  </div>
                  <div className="res-setup-url-row">
                    <span style={{ fontSize: 12, color: 'var(--studio-ink-secondary)' }}>
                      Tailscale HTTPS URL:
                    </span>
                    <code className="res-inline-url" data-testid="tailscale-https-url">
                      {tailscaleHttpsUrl}
                    </code>
                  </div>
                </div>

                {/* Step 2: iPhone Home Screen PWA */}
                <div className="res-setup-step">
                  <div className="res-setup-step-head">
                    <span className="res-setup-num">2</span>
                    <strong>Install Full-Screen iPhone App (Safari PWA)</strong>
                  </div>
                  <ol className="res-setup-ol">
                    <li>
                      Connect the <strong>Tailscale</strong> iOS app on your iPhone, then open{' '}
                      <code>{tailscaleHttpsUrl}</code> in <strong>Safari</strong>.
                    </li>
                    <li>
                      Tap <strong>Share</strong> → <strong>Add to Home Screen</strong> →{' '}
                      <strong>Add</strong> to launch Personal OS in standalone Warm Paper mode.
                    </li>
                  </ol>
                </div>

                {/* Step 3: 1-Tap Apple Shortcut */}
                <div className="res-setup-step">
                  <div className="res-setup-step-head">
                    <span className="res-setup-num">3</span>
                    <strong>1-Tap iOS Share Sheet Shortcut (X.com &amp; Safari)</strong>
                  </div>
                  <ol className="res-setup-ol">
                    <li>
                      In iPhone <strong>Shortcuts</strong>, create{' '}
                      <em>Save to Personal OS</em>, enable <strong>Show in Share Sheet</strong>,
                      and set <strong>Receive URLs from Share Sheet</strong>.
                    </li>
                    <li>
                      Add <strong>Get Contents of URL</strong> → Method: <code>POST</code>, Request
                      Body: <code>JSON</code>, using the URL and JSON body below.
                    </li>
                    <li>
                      Add <strong>Get Dictionary Value</strong> (<code>message</code>) →{' '}
                      <strong>Show Notification</strong> (
                      <em>Saved to Personal OS Resources</em>).
                    </li>
                  </ol>

                  <div className="res-code-header">
                    <span className="res-field-label" style={{ margin: 0 }}>
                      Shortcut POST URL
                    </span>
                    <button
                      type="button"
                      className="res-btn res-btn-surface res-btn-xs"
                      onClick={() =>
                        copyMobileSnippet(
                          'url',
                          shortcutCaptureUrl,
                          'Shortcut capture URL copied'
                        )
                      }
                    >
                      {copiedMobileField === 'url' ? <Check size={12} /> : <Copy size={12} />}
                      {copiedMobileField === 'url' ? 'Copied!' : 'Copy URL'}
                    </button>
                  </div>
                  <div className="res-code-box" data-testid="shortcut-capture-url">
                    {shortcutCaptureUrl}
                  </div>

                  <div className="res-code-header">
                    <span className="res-field-label" style={{ margin: 0 }}>
                      Shortcut JSON Request Body
                    </span>
                    <button
                      type="button"
                      className="res-btn res-btn-surface res-btn-xs"
                      onClick={() =>
                        copyMobileSnippet(
                          'json',
                          shortcutJsonTemplate,
                          'Shortcut JSON body copied'
                        )
                      }
                    >
                      {copiedMobileField === 'json' ? <Check size={12} /> : <Copy size={12} />}
                      {copiedMobileField === 'json' ? 'Copied!' : 'Copy JSON Body'}
                    </button>
                  </div>
                  <pre className="res-code-box res-code-pre" data-testid="shortcut-json-body">
                    {shortcutJsonTemplate}
                  </pre>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="res-btn res-btn-forest res-btn-sm"
                onClick={() => setClipperOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manage Categories Modal */}
      {manageCatsOpen && (
        <div
          className="res-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setManageCatsOpen(false);
          }}
        >
          <div
            className="res-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Manage Resource Categories"
          >
            <div className="res-modal-header">
              <h2 className="res-modal-title">
                <FolderCog size={18} aria-hidden="true" />
                Manage Categories
              </h2>
              <button
                type="button"
                className="res-icon-btn"
                aria-label="Close Manage Categories modal"
                onClick={() => setManageCatsOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <form
              onSubmit={handleCreateCategory}
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <label className="res-field-label" htmlFor="res-new-cat-name">
                New Category
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="res-new-cat-name"
                  type="text"
                  className="res-input"
                  placeholder="e.g. Robotics, Writing, Design…"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                />
                <button
                  type="submit"
                  className="res-btn res-btn-forest res-btn-sm"
                  disabled={catSaving || !newCatName.trim()}
                >
                  <Plus size={14} aria-hidden="true" />
                  Add
                </button>
              </div>
              <div className="res-swatches" role="radiogroup" aria-label="Category color">
                {PALETTE_COLORS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    role="radio"
                    aria-checked={newCatColor === c.key}
                    aria-label={c.label}
                    className={`res-swatch res-dot color-${c.key}${newCatColor === c.key ? ' is-selected' : ''}`}
                    onClick={() => setNewCatColor(c.key)}
                  />
                ))}
              </div>
            </form>

            <div className="res-cat-list">
              {categories.map((cat) => {
                const isGeneral = cat.name.toLowerCase() === 'general';
                const isRenaming = renamingCatId === cat.id;
                return (
                  <div key={cat.id} className="res-cat-row">
                    <button
                      type="button"
                      className={`res-dot color-${cat.color}`}
                      style={{ width: 14, height: 14 }}
                      title="Cycle category color"
                      aria-label={`Change color for ${cat.name}`}
                      onClick={() => {
                        const idx = PALETTE_COLORS.findIndex((p) => p.key === cat.color);
                        const next = PALETTE_COLORS[(idx + 1) % PALETTE_COLORS.length].key;
                        void handleUpdateCategoryColor(cat, next);
                      }}
                    />
                    {isRenaming ? (
                      <input
                        type="text"
                        aria-label={`Rename ${cat.name}`}
                        className="res-input is-paper"
                        style={{ padding: '4px 8px', flex: 1 }}
                        value={renameCatDraft}
                        onChange={(e) => setRenameCatDraft(e.target.value)}
                        onBlur={() => void handleRenameCategory(cat)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleRenameCategory(cat);
                          } else if (e.key === 'Escape') {
                            setRenamingCatId(null);
                          }
                        }}
                        autoFocus
                      />
                    ) : (
                      <span style={{ flex: 1, fontSize: 13.5, fontWeight: 500 }}>
                        {cat.name}{' '}
                        <span style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                          ({cat.item_count})
                        </span>
                      </span>
                    )}

                    {isGeneral ? (
                      <span style={{ fontSize: 11.5, color: 'var(--studio-ink-muted)' }}>
                        Default
                      </span>
                    ) : (
                      <div className="res-card-actions">
                        <button
                          type="button"
                          className="res-btn res-btn-ghost res-btn-xs"
                          onClick={() => {
                            setRenamingCatId(cat.id);
                            setRenameCatDraft(cat.name);
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="res-btn res-btn-danger res-btn-xs"
                          aria-label={`Delete category ${cat.name}`}
                          onClick={() => void handleDeleteCategory(cat)}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                Deleting a category safely moves its saved items to General.
              </span>
              <button
                type="button"
                className="res-btn res-btn-forest res-btn-sm"
                onClick={() => setManageCatsOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div role="status" className="res-toast">
          {toast}
        </div>
      )}
    </main>
  );
}
