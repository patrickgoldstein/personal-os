import { Inline, type Citation } from './Synthesis';
import './synthesis.css';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CalendarPlus,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clock,
  Gift,
  Heart,
  ListChecks,
  Mail,
  MapPin,
  MessageSquarePlus,
  Pencil,
  Plus,
  Repeat,
  Search,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  FIELD_LIMITS,
  type GiftItem,
  type GiftStatus,
  type Interaction,
  type InteractionChannel,
  type PeopleEvent,
  type PeopleEventDraft,
  type PeopleEventKind,
  type Person,
  type PersonCircle,
  type PersonDraft,
  type PersonTask,
  type TaskAnchor,
  type TaskRecurrence,
} from './studioTypes';

interface PeopleTabProps {
  today: string;
  people: Person[];
  interactions: Interaction[];
  events: PeopleEvent[];
  onCreatePerson: (draft: PersonDraft) => Promise<Person>;
  onUpdatePerson: (person: Person, immediate?: boolean) => Promise<void>;
  onDeletePerson: (personId: number) => Promise<void>;
  onLogInteraction: (
    personId: number,
    payload: {
      date: string;
      channel: InteractionChannel;
      summary: string;
      followUp: string;
      nextAskAbout?: string;
    },
  ) => Promise<void>;
  onCreateEvent: (draft: PeopleEventDraft) => Promise<PeopleEvent>;
  onUpdateEvent: (ev: PeopleEvent) => Promise<void>;
  onDeleteEvent: (eventId: number) => Promise<void>;
  onNotify?: (msg: string) => void;
  jumpTarget?: string | number;
  onOpenCitation?: (source: Citation) => void;
}

type PeopleView = 'directory' | 'tasks' | 'radar' | 'events';

interface ResolvedTaskOccurrence {
  dueDateKey: string;
  anchorDateKey: string;
  cycleYear: number;
  completedThisCycle: boolean;
  nextDueDateKey: string;
  missingBirthday: boolean;
}

interface CalendarAgendaItem {
  id: string;
  title: string;
  date: string;
  time: string;
  kind: PeopleEventKind | 'cadence' | 'task';
  personId: number | null;
  personName?: string;
  notes: string;
  source: 'event' | 'birthday' | 'milestone' | 'cadence' | 'task';
  eventRef?: PeopleEvent;
  taskRef?: {
    task: PersonTask;
    person: Person;
    cycleYear: number;
    completed: boolean;
  };
}

const CIRCLE_LABELS: Record<PersonCircle, string> = {
  inner: 'Inner Circle',
  mentors: 'Mentors',
  peers: 'Peers & Builders',
  family: 'Family & Community',
};

const CHANNEL_LABELS: Record<InteractionChannel, string> = {
  coffee: 'Coffee',
  call: 'Call',
  dinner: 'Dinner',
  text: 'Text',
  email: 'Email',
  event: 'Event',
};

const EVENT_KIND_LABELS: Record<PeopleEventKind, string> = {
  birthday: 'Birthday',
  anniversary: 'Anniversary',
  dinner: 'Dinner / Gathering',
  catchup: 'Catch-up',
  milestone: 'Milestone',
  other: 'Event',
};

function toLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDateKey(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function addDays(d: Date, days: number): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() + days);
  return copy;
}

function daysBetweenKeys(fromIso: string, toIso: string): number {
  const a = parseDateKey(fromIso).getTime();
  const b = parseDateKey(toIso).getTime();
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

function buildDateKeyForYear(year: number, mmdd: string): string {
  const [mRaw, dRaw] = mmdd.split('-').map(Number);
  const month = Math.max(1, Math.min(12, mRaw || 1));
  const lastDay = new Date(year, month, 0).getDate();
  const day = Math.max(1, Math.min(lastDay, dRaw || 1));
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatShortDate(iso: string): string {
  if (!iso) return '—';
  return parseDateKey(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function formatShortDateWithYear(iso: string): string {
  if (!iso) return '—';
  return parseDateKey(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function extractMmDd(dateStr: string): string | null {
  if (!dateStr) return null;
  if (/^\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr.slice(5, 10);
  return null;
}

function formatMmDd(mmdd: string | null): string {
  if (!mmdd) return '';
  return formatShortDate(buildDateKeyForYear(2026, mmdd));
}

function formatFullDate(iso: string): string {
  if (!iso) return '—';
  return parseDateKey(iso).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

function formatTime12h(timeStr: string): string {
  if (!timeStr) return 'All day';
  const [hh, mm] = timeStr.split(':').map(Number);
  if (Number.isNaN(hh)) return timeStr;
  const suffix = hh >= 12 ? 'PM' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}:${String(mm || 0).padStart(2, '0')} ${suffix}`;
}

function resolveTaskOccurrence(
  task: PersonTask,
  person: Person,
  todayKey: string,
): ResolvedTaskOccurrence {
  const todayDate = parseDateKey(todayKey);
  const thisYear = todayDate.getFullYear();
  const offset = Math.max(0, Math.min(90, Number(task.daysBefore) || 0));

  if (task.recurrence === 'once') {
    if (task.anchor === 'birthday') {
      const bMmDd = extractMmDd(person.birthday);
      if (bMmDd) {
        const anchorThisYear = buildDateKeyForYear(thisYear, bMmDd);
        const cycleYear =
          daysBetweenKeys(anchorThisYear, todayKey) > 30 ? thisYear + 1 : thisYear;
        const anchorDateKey = buildDateKeyForYear(cycleYear, bMmDd);
        const dueDateKey = toLocalDateKey(addDays(parseDateKey(anchorDateKey), -offset));
        return {
          dueDateKey,
          anchorDateKey,
          cycleYear,
          completedThisCycle: Boolean(task.completed),
          nextDueDateKey: '',
          missingBirthday: false,
        };
      }
      const fallback = task.dueDate || todayKey;
      return {
        dueDateKey: fallback,
        anchorDateKey: fallback,
        cycleYear: parseDateKey(fallback).getFullYear(),
        completedThisCycle: Boolean(task.completed),
        nextDueDateKey: '',
        missingBirthday: true,
      };
    }
    const due = task.dueDate || todayKey;
    return {
      dueDateKey: due,
      anchorDateKey: due,
      cycleYear: parseDateKey(due).getFullYear(),
      completedThisCycle: Boolean(task.completed),
      nextDueDateKey: '',
      missingBirthday: false,
    };
  }

  const baseMmDd =
    task.anchor === 'birthday'
      ? extractMmDd(person.birthday) || extractMmDd(task.dueDate)
      : extractMmDd(task.dueDate) || extractMmDd(person.birthday);

  if (!baseMmDd) {
    const fallback = task.dueDate || todayKey;
    return {
      dueDateKey: fallback,
      anchorDateKey: fallback,
      cycleYear: thisYear,
      completedThisCycle: (task.completedYears || []).includes(thisYear),
      nextDueDateKey: '',
      missingBirthday: task.anchor === 'birthday',
    };
  }

  const anchorThisYear = buildDateKeyForYear(thisYear, baseMmDd);
  const cycleYear =
    daysBetweenKeys(anchorThisYear, todayKey) > 30 ? thisYear + 1 : thisYear;
  const anchorDateKey = buildDateKeyForYear(cycleYear, baseMmDd);
  const dueDateKey = toLocalDateKey(addDays(parseDateKey(anchorDateKey), -offset));
  const nextAnchor = buildDateKeyForYear(cycleYear + 1, baseMmDd);
  const nextDueDateKey = toLocalDateKey(addDays(parseDateKey(nextAnchor), -offset));

  return {
    dueDateKey,
    anchorDateKey,
    cycleYear,
    completedThisCycle: (task.completedYears || []).includes(cycleYear),
    nextDueDateKey,
    missingBirthday: task.anchor === 'birthday' && !extractMmDd(person.birthday),
  };
}

function formatDueCountdown(
  dueDateKey: string,
  todayKey: string,
): { label: string; urgent: boolean } {
  if (!dueDateKey) return { label: 'Undated', urgent: false };
  const diff = daysBetweenKeys(todayKey, dueDateKey);
  if (diff < 0) return { label: `Overdue ${Math.abs(diff)}d`, urgent: true };
  if (diff === 0) return { label: 'Due today', urgent: true };
  if (diff === 1) return { label: 'Tomorrow', urgent: true };
  if (diff <= 14) return { label: `In ${diff}d`, urgent: false };
  return { label: formatShortDate(dueDateKey), urgent: false };
}

function describeTaskSchedule(
  task: PersonTask,
  person: Person,
  occ: ResolvedTaskOccurrence,
): string {
  const freq = task.recurrence === 'yearly' ? 'Yearly' : 'One-off';
  if (task.anchor === 'birthday') {
    const bStr = formatMmDd(extractMmDd(person.birthday));
    if (occ.missingBirthday) return `${freq} · Birthday not set`;
    if (task.daysBefore > 0) return `${freq} · ${task.daysBefore}d before birthday (${bStr})`;
    return `${freq} · On or before birthday (${bStr})`;
  }
  return `${freq} · ${formatShortDate(occ.dueDateKey)}`;
}

function getCadenceInfo(person: Person, todayKey: string) {
  const daysSince = person.lastContacted
    ? Math.max(0, daysBetweenKeys(person.lastContacted, todayKey))
    : 999;
  const daysUntilDue = person.cadenceDays - daysSince;
  const dueDateKey = person.lastContacted
    ? toLocalDateKey(addDays(parseDateKey(person.lastContacted), person.cadenceDays))
    : todayKey;
  const status: 'overdue' | 'due_soon' | 'healthy' =
    daysUntilDue <= 0 ? 'overdue' : daysUntilDue <= 5 ? 'due_soon' : 'healthy';
  return { daysSince, daysUntilDue, dueDateKey, status };
}

function initialsOf(name: string): string {
  return (
    name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || '?'
  );
}

export const PeopleTab: React.FC<PeopleTabProps> = ({
  today,
  people,
  interactions,
  events,
  onCreatePerson,
  onUpdatePerson,
  onDeletePerson,
  onLogInteraction,
  onCreateEvent,
  onUpdateEvent,
  onDeleteEvent,
  onNotify,
  jumpTarget,
  onOpenCitation,
}) => {
  const todayKey = today;
  const [prep, setPrep] = useState<{ last_time: string; open_follow_ups: { date: string; text: string; citation_id: string }[]; ask_about: string[]; ask_about_citation: string | null; worth_sharing: Citation[]; citations: Citation[] } | null>(null);
  const [prepError, setPrepError] = useState('');
  const [prepLoading, setPrepLoading] = useState(false);
  async function prepareCatchup(personId: number) {
    setPrepLoading(true); setPrepError('');
    try {
      const response = await fetch(`/api/people/${personId}/catchup-prep`, { method: 'POST' });
      if (!response.ok) throw new Error('Request failed');
      setPrep(await response.json());
    } catch { setPrepError('Could not prepare this brief. Please try again.'); } finally { setPrepLoading(false); }
  }


  const [view, setView] = useState<PeopleView>('directory');
  const [circleFilter, setCircleFilter] = useState<'all' | PersonCircle>('all');
  const [search, setSearch] = useState('');
  const [selectedPersonId, setSelectedPersonId] = useState<number | null>(people[0]?.id ?? null);

  // Tasks tab filters
  const [taskStatusFilter, setTaskStatusFilter] = useState<'open' | 'completed' | 'all'>('open');
  const [taskRecurrenceFilter, setTaskRecurrenceFilter] = useState<'all' | TaskRecurrence>('all');

  // Calendar modal
  const [showCalendarModal, setShowCalendarModal] = useState(false);
  const [calendarWindowOffset, setCalendarWindowOffset] = useState(0);
  const [calendarSelectedDate, setCalendarSelectedDate] = useState<string>(todayKey);

  // Event modal
  const [showEventModal, setShowEventModal] = useState(false);
  const [editingEventId, setEditingEventId] = useState<number | null>(null);
  const [evTitle, setEvTitle] = useState('');
  const [evKind, setEvKind] = useState<PeopleEventKind>('birthday');
  const [evDate, setEvDate] = useState(todayKey);
  const [evTime, setEvTime] = useState('');
  const [evPersonId, setEvPersonId] = useState<string>('');
  const [evRecurring, setEvRecurring] = useState(true);
  const [evNotes, setEvNotes] = useState('');

  // Task modal
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editingTaskOrigPersonId, setEditingTaskOrigPersonId] = useState<number | null>(null);
  const [tkPersonId, setTkPersonId] = useState<string>('');
  const [tkTitle, setTkTitle] = useState('');
  const [tkRecurrence, setTkRecurrence] = useState<TaskRecurrence>('yearly');
  const [tkAnchor, setTkAnchor] = useState<TaskAnchor>('birthday');
  const [tkDaysBefore, setTkDaysBefore] = useState<number>(14);
  const [tkDueDate, setTkDueDate] = useState<string>(todayKey);
  const [tkBirthdayOverride, setTkBirthdayOverride] = useState<string>('');
  const [tkNotes, setTkNotes] = useState('');

  // Person Add / Edit modal
  const [showPersonModal, setShowPersonModal] = useState(false);
  const [editingPersonId, setEditingPersonId] = useState<number | null>(null);
  const [npName, setNpName] = useState('');
  const [npRole, setNpRole] = useState('');
  const [npCompany, setNpCompany] = useState('');
  const [npLocation, setNpLocation] = useState('');
  const [npEmail, setNpEmail] = useState('');
  const [npCircle, setNpCircle] = useState<PersonCircle>('peers');
  const [npCadence, setNpCadence] = useState('30');
  const [npLastContacted, setNpLastContacted] = useState(todayKey);
  const [npBirthday, setNpBirthday] = useState('');
  const [npHowWeMet, setNpHowWeMet] = useState('');
  const [npAskNext, setNpAskNext] = useState('');

  // Log Catch-up modal
  const [showTouchpointModal, setShowTouchpointModal] = useState(false);
  const [tpPersonId, setTpPersonId] = useState<number | null>(null);
  const [tpChannel, setTpChannel] = useState<InteractionChannel>('call');
  const [tpDate, setTpDate] = useState(todayKey);
  const [tpSummary, setTpSummary] = useState('');
  const [tpFollowUp, setTpFollowUp] = useState('');

  // Inline dossier adders
  const [newFact, setNewFact] = useState('');
  const [newGiftTitle, setNewGiftTitle] = useState('');
  const [newGiftOccasion, setNewGiftOccasion] = useState('');
  const [newMilestoneTitle, setNewMilestoneTitle] = useState('');
  const [newMilestoneDate, setNewMilestoneDate] = useState('');

  // Handle jump target from Today Reminders or Global Search
  useEffect(() => {
    if (!jumpTarget) return;
    const raw = String(jumpTarget);
    if (raw.startsWith('event:')) {
      setView('events');
    } else if (/^\d+$/.test(raw) && Number(raw) > 0) {
      setSelectedPersonId(Number(raw));
      setView('directory');
    }
  }, [jumpTarget]);

  useEffect(() => {
    if (people.length > 0 && !people.some((p) => p.id === selectedPersonId)) {
      setSelectedPersonId(people[0].id);
    } else if (people.length === 0) {
      setSelectedPersonId(null);
    }
  }, [people, selectedPersonId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showTouchpointModal) setShowTouchpointModal(false);
      else if (showPersonModal) setShowPersonModal(false);
      else if (showEventModal) setShowEventModal(false);
      else if (showTaskModal) setShowTaskModal(false);
      else if (showCalendarModal) setShowCalendarModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showTouchpointModal, showPersonModal, showEventModal, showTaskModal, showCalendarModal]);

  useEffect(() => {
    if (!prep) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPrep(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prep]);

  const peopleById = useMemo(
    () => Object.fromEntries(people.map((p) => [p.id, p])) as Record<number, Person>,
    [people],
  );

  const allResolvedTasks = useMemo(() => {
    const rows: Array<{
      person: Person;
      task: PersonTask;
      occ: ResolvedTaskOccurrence;
    }> = [];
    for (const person of people) {
      for (const task of person.tasks || []) {
        rows.push({
          person,
          task,
          occ: resolveTaskOccurrence(task, person, todayKey),
        });
      }
    }
    return rows.sort((a, b) => {
      if (a.occ.completedThisCycle !== b.occ.completedThisCycle) {
        return a.occ.completedThisCycle ? 1 : -1;
      }
      return a.occ.dueDateKey.localeCompare(b.occ.dueDateKey);
    });
  }, [people, todayKey]);

  const openTaskCount = useMemo(
    () => allResolvedTasks.filter((r) => !r.occ.completedThisCycle).length,
    [allResolvedTasks],
  );

  const handleToggleTaskCompletion = async (
    person: Person,
    task: PersonTask,
    cycleYear: number,
  ) => {
    let feedback = '';
    const nextTasks = (person.tasks || []).map((t) => {
      if (t.id !== task.id) return t;
      if (t.recurrence === 'yearly') {
        const years = t.completedYears || [];
        const alreadyDone = years.includes(cycleYear);
        const nextYears = alreadyDone
          ? years.filter((y) => y !== cycleYear)
          : [...years, cycleYear];
        feedback = alreadyDone
          ? `Reopened for ${cycleYear}`
          : `Completed for ${cycleYear} · Recurs next year`;
        return { ...t, completedYears: nextYears };
      }
      const nextDone = !t.completed;
      feedback = nextDone ? 'Task completed' : 'Task reopened';
      return { ...t, completed: nextDone };
    });

    await onUpdatePerson({ ...person, tasks: nextTasks }, true);
    if (feedback && onNotify) onNotify(feedback);
  };

  const handleDeleteTask = async (person: Person, taskId: string) => {
    const nextTasks = (person.tasks || []).filter((t) => t.id !== taskId);
    await onUpdatePerson({ ...person, tasks: nextTasks }, true);
    onNotify?.('Task removed');
  };

  const collectAgendaForRange = useMemo(() => {
    return (startIso: string, endIso: string): Record<string, CalendarAgendaItem[]> => {
      const map: Record<string, CalendarAgendaItem[]> = {};
      const push = (item: CalendarAgendaItem) => {
        if (!map[item.date]) map[item.date] = [];
        map[item.date].push(item);
      };

      const startDate = parseDateKey(startIso);
      const endDate = parseDateKey(endIso);
      const spanDays = Math.max(0, daysBetweenKeys(startIso, endIso));
      const rangeDateKeys: string[] = [];
      for (let i = 0; i <= spanDays; i++) {
        rangeDateKeys.push(toLocalDateKey(addDays(startDate, i)));
      }
      const mmddToDates: Record<string, string[]> = {};
      for (const dk of rangeDateKeys) {
        const mmdd = dk.slice(5, 10);
        if (!mmddToDates[mmdd]) mmddToDates[mmdd] = [];
        mmddToDates[mmdd].push(dk);
      }

      const coveredBirthdayPersonOnDate = new Set<string>();
      const coveredMilestoneKey = new Set<string>();

      for (const ev of events) {
        const personName = ev.personId !== null ? peopleById[ev.personId]?.name : undefined;
        if (ev.recurringYearly) {
          const mmdd = extractMmDd(ev.date);
          if (mmdd && mmddToDates[mmdd]) {
            for (const matchedDate of mmddToDates[mmdd]) {
              if (ev.kind === 'birthday' && ev.personId !== null) {
                coveredBirthdayPersonOnDate.add(`${ev.personId}:${matchedDate}`);
              }
              push({
                id: `${ev.id}-${matchedDate}`,
                title: ev.title,
                date: matchedDate,
                time: ev.time,
                kind: ev.kind,
                personId: ev.personId,
                personName,
                notes: ev.notes,
                source: 'event',
                eventRef: ev,
              });
            }
          }
        } else if (ev.date >= startIso && ev.date <= endIso) {
          if (ev.kind === 'birthday' && ev.personId !== null) {
            coveredBirthdayPersonOnDate.add(`${ev.personId}:${ev.date}`);
          }
          if (ev.personId !== null) {
            coveredMilestoneKey.add(`${ev.personId}:${ev.date}`);
          }
          push({
            id: `ev-${ev.id}`,
            title: ev.title,
            date: ev.date,
            time: ev.time,
            kind: ev.kind,
            personId: ev.personId,
            personName,
            notes: ev.notes,
            source: 'event',
            eventRef: ev,
          });
        }
      }

      const startYear = startDate.getFullYear();
      const endYear = endDate.getFullYear();

      for (const person of people) {
        const bMmDd = extractMmDd(person.birthday);
        if (bMmDd && mmddToDates[bMmDd]) {
          for (const matchedDate of mmddToDates[bMmDd]) {
            if (!coveredBirthdayPersonOnDate.has(`${person.id}:${matchedDate}`)) {
              push({
                id: `bday-${person.id}-${matchedDate}`,
                title: `${person.name}'s Birthday`,
                date: matchedDate,
                time: '',
                kind: 'birthday',
                personId: person.id,
                personName: person.name,
                notes:
                  person.gifts.length > 0
                    ? `Gift idea: ${person.gifts[0].title}`
                    : 'Reach out and celebrate.',
                source: 'birthday',
              });
            }
          }
        }

        for (const ms of person.milestones) {
          if (
            ms.date >= startIso &&
            ms.date <= endIso &&
            ms.title.toLowerCase() !== 'birthday' &&
            !coveredMilestoneKey.has(`${person.id}:${ms.date}`)
          ) {
            push({
              id: `ms-${person.id}-${ms.id}`,
              title: `${ms.title} (${person.name})`,
              date: ms.date,
              time: '',
              kind: 'milestone',
              personId: person.id,
              personName: person.name,
              notes: person.askAboutNext || '',
              source: 'milestone',
            });
          }
        }

        for (const task of person.tasks || []) {
          const offset = Math.max(0, Math.min(90, Number(task.daysBefore) || 0));
          if (task.recurrence === 'yearly') {
            const baseMmDd =
              task.anchor === 'birthday'
                ? extractMmDd(person.birthday) || extractMmDd(task.dueDate)
                : extractMmDd(task.dueDate) || extractMmDd(person.birthday);
            if (baseMmDd) {
              for (let yr = startYear; yr <= endYear + 1; yr++) {
                const anchorDk = buildDateKeyForYear(yr, baseMmDd);
                const dueDk = toLocalDateKey(addDays(parseDateKey(anchorDk), -offset));
                if (dueDk >= startIso && dueDk <= endIso) {
                  const isDone = (task.completedYears || []).includes(yr);
                  push({
                    id: `task-${person.id}-${task.id}-${yr}`,
                    title: task.title,
                    date: dueDk,
                    time: '',
                    kind: 'task',
                    personId: person.id,
                    personName: person.name,
                    notes:
                      task.notes ||
                      (task.anchor === 'birthday'
                        ? offset > 0
                          ? `${offset} days before ${person.name}'s birthday (${formatShortDate(anchorDk)})`
                          : `On or before ${person.name}'s birthday (${formatShortDate(anchorDk)})`
                        : `Yearly task (${yr})`),
                    source: 'task',
                    taskRef: { task, person, cycleYear: yr, completed: isDone },
                  });
                }
              }
            }
          } else {
            const occ = resolveTaskOccurrence(task, person, todayKey);
            if (occ.dueDateKey >= startIso && occ.dueDateKey <= endIso) {
              push({
                id: `task-${person.id}-${task.id}`,
                title: task.title,
                date: occ.dueDateKey,
                time: '',
                kind: 'task',
                personId: person.id,
                personName: person.name,
                notes: task.notes || `One-off task for ${person.name}`,
                source: 'task',
                taskRef: {
                  task,
                  person,
                  cycleYear: occ.cycleYear,
                  completed: occ.completedThisCycle,
                },
              });
            }
          }
        }

        const cadence = getCadenceInfo(person, todayKey);
        if (cadence.dueDateKey >= startIso && cadence.dueDateKey <= endIso) {
          push({
            id: `cadence-${person.id}-${cadence.dueDateKey}`,
            title: `Check in with ${person.name}`,
            date: cadence.dueDateKey,
            time: '',
            kind: 'cadence',
            personId: person.id,
            personName: person.name,
            notes: person.askAboutNext || `Every ${person.cadenceDays} days cadence`,
            source: 'cadence',
          });
        }
      }

      for (const key of Object.keys(map)) {
        map[key].sort((a, b) => {
          if (!a.time && b.time) return -1;
          if (a.time && !b.time) return 1;
          return a.time.localeCompare(b.time);
        });
      }

      return map;
    };
  }, [events, people, peopleById, todayKey]);

  const nextTwoWeeksEndKey = useMemo(
    () => toLocalDateKey(addDays(parseDateKey(todayKey), 14)),
    [todayKey],
  );

  const upcomingTwoWeekItems = useMemo(() => {
    const byDay = collectAgendaForRange(todayKey, nextTwoWeeksEndKey);
    return Object.values(byDay)
      .flat()
      .filter((item) => !(item.source === 'task' && item.taskRef?.completed))
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
  }, [collectAgendaForRange, todayKey, nextTwoWeeksEndKey]);

  const calendarGridData = useMemo(() => {
    const windowStart = addDays(parseDateKey(todayKey), calendarWindowOffset * 14);
    const windowEnd = addDays(windowStart, 14);
    const windowStartKey = toLocalDateKey(windowStart);
    const windowEndKey = toLocalDateKey(windowEnd);

    const gridStart = addDays(windowStart, -windowStart.getDay());
    const gridEnd = addDays(windowEnd, 6 - windowEnd.getDay());
    const totalCells = daysBetweenKeys(toLocalDateKey(gridStart), toLocalDateKey(gridEnd)) + 1;

    const cells: Array<{
      dateKey: string;
      dayNum: number;
      monthShort: string;
      isFirstOfMonth: boolean;
      inWindow: boolean;
      isToday: boolean;
    }> = [];

    for (let i = 0; i < totalCells; i++) {
      const d = addDays(gridStart, i);
      const dk = toLocalDateKey(d);
      cells.push({
        dateKey: dk,
        dayNum: d.getDate(),
        monthShort: d.toLocaleDateString('en-US', { month: 'short' }),
        isFirstOfMonth: d.getDate() === 1,
        inWindow: dk >= windowStartKey && dk <= windowEndKey,
        isToday: dk === todayKey,
      });
    }

    const agendaByDate = collectAgendaForRange(
      toLocalDateKey(gridStart),
      toLocalDateKey(gridEnd),
    );

    const rangeLabel = `${windowStart.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    })} – ${windowEnd.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })}`;

    return { cells, agendaByDate, rangeLabel };
  }, [todayKey, calendarWindowOffset, collectAgendaForRange]);

  const enrichedPeople = useMemo(() => {
    return people
      .map((person) => {
        const openTasks = (person.tasks || []).filter(
          (t) => !resolveTaskOccurrence(t, person, todayKey).completedThisCycle,
        ).length;
        return {
          person,
          cadence: getCadenceInfo(person, todayKey),
          openTasks,
        };
      })
      .sort((a, b) => a.cadence.daysUntilDue - b.cadence.daysUntilDue);
  }, [people, todayKey]);

  const overdueCount = useMemo(
    () => enrichedPeople.filter((x) => x.cadence.status === 'overdue').length,
    [enrichedPeople],
  );

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase();
    return enrichedPeople.filter(({ person }) => {
      if (circleFilter !== 'all' && person.circle !== circleFilter) return false;
      if (!q) return true;
      return (
        person.name.toLowerCase().includes(q) ||
        person.role.toLowerCase().includes(q) ||
        person.company.toLowerCase().includes(q) ||
        person.location.toLowerCase().includes(q) ||
        person.facts.some((f) => f.toLowerCase().includes(q)) ||
        (person.tasks || []).some((t) => t.title.toLowerCase().includes(q))
      );
    });
  }, [enrichedPeople, circleFilter, search]);

  const selectedPerson = useMemo(
    () =>
      (selectedPersonId !== null ? people.find((p) => p.id === selectedPersonId) : null) ??
      filteredPeople[0]?.person ??
      null,
    [people, selectedPersonId, filteredPeople],
  );

  const selectedPersonTasks = useMemo(() => {
    if (!selectedPerson) return [];
    return (selectedPerson.tasks || [])
      .map((task) => ({
        task,
        occ: resolveTaskOccurrence(task, selectedPerson, todayKey),
      }))
      .sort((a, b) => {
        if (a.occ.completedThisCycle !== b.occ.completedThisCycle) {
          return a.occ.completedThisCycle ? 1 : -1;
        }
        return a.occ.dueDateKey.localeCompare(b.occ.dueDateKey);
      });
  }, [selectedPerson, todayKey]);

  const selectedInteractions = useMemo(() => {
    if (!selectedPerson) return [];
    return interactions
      .filter((i) => i.personId === selectedPerson.id)
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [interactions, selectedPerson]);

  const selectedPersonEvents = useMemo(() => {
    if (!selectedPerson) return [];
    return events
      .filter((e) => e.personId === selectedPerson.id)
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [events, selectedPerson]);

  const filteredAllTasks = useMemo(() => {
    return allResolvedTasks.filter(({ task, occ }) => {
      if (taskStatusFilter === 'open' && occ.completedThisCycle) return false;
      if (taskStatusFilter === 'completed' && !occ.completedThisCycle) return false;
      if (taskRecurrenceFilter !== 'all' && task.recurrence !== taskRecurrenceFilter) return false;
      return true;
    });
  }, [allResolvedTasks, taskStatusFilter, taskRecurrenceFilter]);

  const allGiftsLedger = useMemo(
    () => people.flatMap((person) => person.gifts.map((gift) => ({ person, gift }))),
    [people],
  );

  // Modal openers
  const openAddPersonModal = () => {
    setEditingPersonId(null);
    setNpName('');
    setNpRole('');
    setNpCompany('');
    setNpLocation('');
    setNpEmail('');
    setNpCircle('peers');
    setNpCadence('30');
    setNpLastContacted(todayKey);
    setNpBirthday('');
    setNpHowWeMet('');
    setNpAskNext('');
    setShowPersonModal(true);
  };

  const openEditPersonModal = (person: Person) => {
    setEditingPersonId(person.id);
    setNpName(person.name);
    setNpRole(person.role);
    setNpCompany(person.company);
    setNpLocation(person.location);
    setNpEmail(person.email);
    setNpCircle(person.circle);
    setNpCadence(String(person.cadenceDays));
    setNpLastContacted(person.lastContacted || '');
    setNpBirthday(person.birthday);
    setNpHowWeMet(person.howWeMet);
    setNpAskNext(person.askAboutNext);
    setShowPersonModal(true);
  };

  const handleSavePerson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!npName.trim()) return;
    const existing = editingPersonId !== null ? peopleById[editingPersonId] : undefined;
    const draft: PersonDraft = {
      name: npName.trim(),
      role: npRole.trim(),
      company: npCompany.trim(),
      location: npLocation.trim(),
      email: npEmail.trim(),
      circle: npCircle,
      cadenceDays: Math.max(1, Math.min(3650, Number(npCadence) || 30)),
      lastContacted: npLastContacted.trim(),
      birthday: npBirthday.trim(),
      howWeMet: npHowWeMet.trim(),
      askAboutNext: npAskNext.trim(),
      facts: existing?.facts ?? [],
      gifts: existing?.gifts ?? [],
      milestones: existing?.milestones ?? [],
      tasks: existing?.tasks ?? [],
    };
    if (existing) {
      await onUpdatePerson({ ...draft, id: existing.id }, true);
      onNotify?.(`Updated ${draft.name}`);
    } else {
      const created = await onCreatePerson(draft);
      setSelectedPersonId(created.id);
    }
    setShowPersonModal(false);
  };

  const openAddTaskModal = (opts?: { personId?: number; date?: string }) => {
    const pid = opts?.personId ?? selectedPerson?.id ?? people[0]?.id ?? null;
    const target = pid !== null ? peopleById[pid] : undefined;
    setEditingTaskId(null);
    setEditingTaskOrigPersonId(pid);
    setTkPersonId(pid !== null ? String(pid) : '');
    setTkTitle('');
    setTkRecurrence('yearly');
    setTkAnchor(opts?.date ? 'custom_date' : 'birthday');
    setTkDaysBefore(14);
    setTkDueDate(opts?.date ?? todayKey);
    setTkBirthdayOverride(target?.birthday ?? '');
    setTkNotes('');
    setShowTaskModal(true);
  };

  const openEditTaskModal = (person: Person, task: PersonTask) => {
    setEditingTaskId(task.id);
    setEditingTaskOrigPersonId(person.id);
    setTkPersonId(String(person.id));
    setTkTitle(task.title);
    setTkRecurrence(task.recurrence);
    setTkAnchor(task.anchor);
    setTkDaysBefore(task.daysBefore);
    setTkDueDate(task.dueDate || todayKey);
    setTkBirthdayOverride(person.birthday || '');
    setTkNotes(task.notes || '');
    setShowTaskModal(true);
  };

  const handleSaveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetPerson = tkPersonId ? peopleById[Number(tkPersonId)] : undefined;
    if (!targetPerson || !tkTitle.trim()) return;

    const existingTask =
      editingTaskId && editingTaskOrigPersonId !== null
        ? peopleById[editingTaskOrigPersonId]?.tasks.find((t) => t.id === editingTaskId)
        : undefined;

    const newTask: PersonTask = {
      id: editingTaskId ?? `task-${Date.now()}`,
      title: tkTitle.trim(),
      recurrence: tkRecurrence,
      anchor: tkAnchor,
      dueDate: tkAnchor === 'custom_date' ? tkDueDate || todayKey : '',
      daysBefore:
        tkAnchor === 'birthday' ? Math.max(0, Math.min(90, Number(tkDaysBefore) || 0)) : 0,
      completed: existingTask?.completed ?? false,
      completedYears: existingTask?.completedYears ?? [],
      notes: tkNotes.trim(),
    };

    const updatedBirthday =
      tkAnchor === 'birthday' && !targetPerson.birthday && tkBirthdayOverride.trim()
        ? tkBirthdayOverride.trim()
        : targetPerson.birthday;

    if (
      editingTaskId &&
      editingTaskOrigPersonId !== null &&
      editingTaskOrigPersonId !== targetPerson.id
    ) {
      const origPerson = peopleById[editingTaskOrigPersonId];
      if (origPerson) {
        await onUpdatePerson(
          {
            ...origPerson,
            tasks: (origPerson.tasks || []).filter((t) => t.id !== editingTaskId),
          },
          true,
        );
      }
      await onUpdatePerson(
        {
          ...targetPerson,
          birthday: updatedBirthday,
          tasks: [newTask, ...(targetPerson.tasks || [])],
        },
        true,
      );
    } else {
      const currentTasks = targetPerson.tasks || [];
      const nextTasks = editingTaskId
        ? currentTasks.map((t) => (t.id === editingTaskId ? newTask : t))
        : [newTask, ...currentTasks];
      await onUpdatePerson(
        {
          ...targetPerson,
          birthday: updatedBirthday,
          tasks: nextTasks,
        },
        true,
      );
    }

    onNotify?.(editingTaskId ? 'Task updated' : `Task attached to ${targetPerson.name}`);
    setShowTaskModal(false);
  };

  const taskModalPreview = useMemo(() => {
    const target = tkPersonId ? peopleById[Number(tkPersonId)] : undefined;
    if (!target) return null;
    const simulatedPerson: Person = {
      ...target,
      birthday: target.birthday || tkBirthdayOverride.trim(),
    };
    const simulatedTask: PersonTask = {
      id: 'preview',
      title: tkTitle || 'Task',
      recurrence: tkRecurrence,
      anchor: tkAnchor,
      dueDate: tkDueDate,
      daysBefore: tkDaysBefore,
      completed: false,
      completedYears: [],
      notes: '',
    };
    return resolveTaskOccurrence(simulatedTask, simulatedPerson, todayKey);
  }, [
    peopleById,
    tkPersonId,
    tkBirthdayOverride,
    tkTitle,
    tkRecurrence,
    tkAnchor,
    tkDueDate,
    tkDaysBefore,
    todayKey,
  ]);

  const openAddEventModal = (opts?: {
    date?: string;
    personId?: number;
    kind?: PeopleEventKind;
  }) => {
    setEditingEventId(null);
    setEvTitle('');
    const kind = opts?.kind ?? 'birthday';
    setEvKind(kind);
    setEvDate(opts?.date ?? todayKey);
    setEvTime(kind === 'birthday' || kind === 'anniversary' ? '' : '18:00');
    setEvPersonId(opts?.personId !== undefined ? String(opts.personId) : '');
    setEvRecurring(kind === 'birthday' || kind === 'anniversary');
    setEvNotes('');
    setShowEventModal(true);
  };

  const openEditEventModal = (ev: PeopleEvent) => {
    setEditingEventId(ev.id);
    setEvTitle(ev.title);
    setEvKind(ev.kind);
    setEvDate(ev.date);
    setEvTime(ev.time);
    setEvPersonId(ev.personId !== null ? String(ev.personId) : '');
    setEvRecurring(ev.recurringYearly);
    setEvNotes(ev.notes);
    setShowEventModal(true);
  };

  const handleSaveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim() || !evDate) return;
    const draft: PeopleEventDraft = {
      title: evTitle.trim(),
      date: evDate,
      time: evTime.trim(),
      kind: evKind,
      personId: evPersonId ? Number(evPersonId) : null,
      recurringYearly: evRecurring,
      notes: evNotes.trim(),
    };
    if (editingEventId !== null) {
      await onUpdateEvent({ ...draft, id: editingEventId });
    } else {
      await onCreateEvent(draft);
    }
    setCalendarSelectedDate(evDate);
    setShowEventModal(false);
  };

  const openTouchpointFor = (personId: number) => {
    setTpPersonId(personId);
    setTpChannel('call');
    setTpDate(todayKey);
    setTpSummary('');
    setTpFollowUp('');
    setShowTouchpointModal(true);
  };

  const handleLogTouchpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tpPersonId === null || !tpSummary.trim()) return;
    await onLogInteraction(tpPersonId, {
      date: tpDate || todayKey,
      channel: tpChannel,
      summary: tpSummary.trim(),
      followUp: tpFollowUp.trim(),
      nextAskAbout: tpFollowUp.trim() || undefined,
    });
    setShowTouchpointModal(false);
  };

  const handleAddFact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPerson || !newFact.trim()) return;
    if (selectedPerson.facts.length >= FIELD_LIMITS.personFactsMax) return;
    await onUpdatePerson(
      { ...selectedPerson, facts: [...selectedPerson.facts, newFact.trim()] },
      true,
    );
    setNewFact('');
  };

  const handleRemoveFact = async (idx: number) => {
    if (!selectedPerson) return;
    await onUpdatePerson(
      { ...selectedPerson, facts: selectedPerson.facts.filter((_, i) => i !== idx) },
      true,
    );
  };

  const handleAddGift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPerson || !newGiftTitle.trim()) return;
    if (selectedPerson.gifts.length >= FIELD_LIMITS.personGiftsMax) return;
    const gift: GiftItem = {
      id: `gift-${Date.now()}`,
      title: newGiftTitle.trim(),
      occasion: newGiftOccasion.trim() || 'Thoughtful gift',
      status: 'idea',
    };
    await onUpdatePerson({ ...selectedPerson, gifts: [...selectedPerson.gifts, gift] }, true);
    setNewGiftTitle('');
    setNewGiftOccasion('');
  };

  const handleCycleGiftStatus = async (person: Person, giftId: string) => {
    const order: GiftStatus[] = ['idea', 'bought', 'given'];
    const nextGifts = person.gifts.map((g) =>
      g.id === giftId
        ? { ...g, status: order[(order.indexOf(g.status) + 1) % order.length] }
        : g,
    );
    await onUpdatePerson({ ...person, gifts: nextGifts }, true);
  };

  const handleAddMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPerson || !newMilestoneTitle.trim() || !newMilestoneDate) return;
    if (selectedPerson.milestones.length >= FIELD_LIMITS.personMilestonesMax) return;
    await onUpdatePerson(
      {
        ...selectedPerson,
        milestones: [
          ...selectedPerson.milestones,
          { id: `ms-${Date.now()}`, title: newMilestoneTitle.trim(), date: newMilestoneDate },
        ],
      },
      true,
    );
    setNewMilestoneTitle('');
    setNewMilestoneDate('');
  };

  const selectedDayAgenda = calendarGridData.agendaByDate[calendarSelectedDate] ?? [];

  return (
    <div className="st-stack">
      {prep && <div className="syn-overlay" onClick={() => setPrep(null)}><div className="syn-modal" role="dialog" aria-modal="true" aria-label="Catch-Up Prep" onClick={event => event.stopPropagation()}>
        <div className="st-actions"><h2>Catch-Up Prep · {selectedPerson?.name}</h2><button type="button" className="syn-close" onClick={() => setPrep(null)} aria-label="Close Catch-Up Prep">Close</button></div>
        <section><h2>Last Time</h2><p><Inline text={prep.last_time} sources={prep.citations} open={source => { setPrep(null); onOpenCitation?.(source); }} /></p></section>
        <section><h2>Open Follow-Ups</h2>{prep.open_follow_ups.length ? <ul>{prep.open_follow_ups.map((item, i) => <li key={i}>{item.date} · {item.text} <Inline text={`[${item.citation_id}]`} sources={prep.citations} open={source => { setPrep(null); onOpenCitation?.(source); }} /></li>)}</ul> : <p>None recorded.</p>}</section>
        <section><h2>Ask About</h2>{prep.ask_about.length ? <ul>{prep.ask_about.map((item, i) => <li key={i}>{item} {prep.ask_about_citation && <Inline text={`[${prep.ask_about_citation}]`} sources={prep.citations} open={source => { setPrep(null); onOpenCitation?.(source); }} />}</li>)}</ul> : <p>No topics recorded.</p>}</section>
        <section><h2>Worth Sharing from Your Library</h2>{prep.worth_sharing.length ? prep.worth_sharing.map(source => <p key={source.source_id}><button className="syn-citation" onClick={() => { setPrep(null); onOpenCitation?.(source); }}>[{source.source_id}] {source.title}</button></p>) : <p>No matching items found.</p>}</section>
        <button className="syn-primary" onClick={() => void navigator.clipboard.writeText(`Catch-Up Prep · ${selectedPerson?.name}\nLast Time: ${prep.last_time}\nOpen Follow-Ups: ${prep.open_follow_ups.map(x => `${x.date} ${x.text}`).join('; ')}\nAsk About: ${prep.ask_about.join('; ')}\nWorth Sharing: ${prep.worth_sharing.map(x => x.title).join('; ')}`)}>Copy Brief</button>
      </div></div>}
      {/* Studio Header */}
      <div className="st-header">
        <div>
          <h1 className="st-title">People</h1>
          <p className="st-subtitle">
            Personal CRM · Cadence radar, recurring tasks, remembered details, and your next 2 weeks.
          </p>
        </div>

        <div className="st-actions">
          <button
            type="button"
            onClick={() => {
              setCalendarWindowOffset(0);
              setCalendarSelectedDate(todayKey);
              setShowCalendarModal(true);
            }}
            className="st-btn st-btn-surface"
          >
            <Calendar size={15} style={{ color: 'var(--studio-sage)' }} aria-hidden="true" />
            <span>Next 2 Weeks</span>
            <span className="st-mono" style={{ fontSize: 12, color: 'var(--studio-ink-secondary)' }}>
              ({upcomingTwoWeekItems.length})
            </span>
          </button>

          <button
            type="button"
            disabled={people.length === 0}
            onClick={() => openAddTaskModal()}
            className="st-btn st-btn-indigo-outline"
          >
            <ListChecks size={15} aria-hidden="true" />
            <span>Add Task</span>
          </button>

          <button
            type="button"
            onClick={() => openAddEventModal()}
            className="st-btn st-btn-forest"
          >
            <CalendarPlus size={15} aria-hidden="true" />
            <span>Add Event</span>
          </button>

          <button
            type="button"
            onClick={openAddPersonModal}
            className="st-btn st-btn-primary"
          >
            <UserPlus size={15} aria-hidden="true" />
            <span>Add Person</span>
          </button>
        </div>
      </div>

      {/* Next 2 Weeks Horizon Strip */}
      <section className="st-card">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingBottom: 12,
            borderBottom: '1px solid var(--studio-divider)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2 style={{ fontSize: 17, fontWeight: 600 }}>Next 2 Weeks</h2>
            <span className="st-mono" style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
              {formatShortDate(todayKey)} – {formatShortDate(nextTwoWeeksEndKey)}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setCalendarWindowOffset(0);
              setCalendarSelectedDate(todayKey);
              setShowCalendarModal(true);
            }}
            className="st-link-btn"
            style={{ fontSize: 12.5 }}
          >
            Open 2-Week Calendar →
          </button>
        </div>

        {upcomingTwoWeekItems.length === 0 ? (
          <div
            style={{
              paddingTop: 12,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              fontSize: 13.5,
              color: 'var(--studio-ink-secondary)',
            }}
          >
            <span>No birthdays, tasks, or events scheduled in the next 14 days.</span>
            <button
              type="button"
              onClick={() => openAddEventModal()}
              className="st-link-btn is-forest"
              style={{ fontSize: 12.5 }}
            >
              + Add one
            </button>
          </div>
        ) : (
          <div className="st-grid-4" style={{ marginTop: 12 }}>
            {upcomingTwoWeekItems.slice(0, 4).map((item) => {
              const delta = daysBetweenKeys(todayKey, item.date);
              const whenLabel =
                delta === 0 ? 'Today' : delta === 1 ? 'Tomorrow' : `In ${delta}d`;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setCalendarWindowOffset(0);
                    setCalendarSelectedDate(item.date);
                    setShowCalendarModal(true);
                  }}
                  className="st-horizon-item"
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 11.5,
                      width: '100%',
                    }}
                  >
                    <span className="st-mono" style={{ color: 'var(--studio-ink-secondary)' }}>
                      {formatShortDate(item.date)} · {whenLabel}
                    </span>
                    <span className={`st-ev-text-${item.kind}`} style={{ fontWeight: 600 }}>
                      {item.kind === 'cadence'
                        ? 'Check-in'
                        : item.kind === 'task'
                          ? 'Task'
                          : EVENT_KIND_LABELS[item.kind]}
                    </span>
                  </div>
                  <p style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--studio-ink)' }}>
                    {item.title}
                  </p>
                  <p style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                    {item.source === 'task'
                      ? item.taskRef?.task.recurrence === 'yearly'
                        ? 'Yearly task'
                        : 'One-off task'
                      : formatTime12h(item.time)}
                    {item.personName ? ` · ${item.personName}` : ''}
                  </p>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Sub-navigation Tabs */}
      <div className="st-toolbar">
        <div className="st-subtabs" role="tablist" aria-label="People sections">
          {(
            [
              { id: 'directory', label: 'Directory & Dossier', count: people.length },
              { id: 'tasks', label: 'Tasks', count: openTaskCount },
              { id: 'radar', label: 'Reach-Out Radar', count: overdueCount },
              { id: 'events', label: 'Events & Gifts', count: events.length },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={view === tab.id}
              onClick={() => setView(tab.id)}
              className={`st-subtab${view === tab.id ? ' is-active' : ''}`}
            >
              <span>{tab.label}</span>
              <span className="st-subtab-count">{tab.count}</span>
            </button>
          ))}
        </div>

        {view === 'directory' && (
          <div className="st-filter-row">
            <div className="st-search-wrap">
              <Search size={14} className="st-search-icon" aria-hidden="true" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search people, facts, or tasks"
                placeholder="Search people, facts, tasks..."
                className="st-input is-paper is-search"
              />
            </div>
            <select
              value={circleFilter}
              aria-label="Filter by circle"
              onChange={(e) => setCircleFilter(e.target.value as 'all' | PersonCircle)}
              className="st-select is-paper is-compact"
            >
              <option value="all">All Circles</option>
              <option value="inner">Inner Circle</option>
              <option value="mentors">Mentors</option>
              <option value="peers">Peers &amp; Builders</option>
              <option value="family">Family &amp; Community</option>
            </select>
          </div>
        )}

        {view === 'tasks' && (
          <div className="st-filter-row">
            <div className="st-segmented" role="group" aria-label="Filter tasks by completion">
              {(
                [
                  { id: 'open', label: 'Open' },
                  { id: 'completed', label: 'Completed' },
                  { id: 'all', label: 'All' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={taskStatusFilter === s.id}
                  onClick={() => setTaskStatusFilter(s.id)}
                  className={`st-seg-btn${taskStatusFilter === s.id ? ' is-active' : ''}`}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <select
              value={taskRecurrenceFilter}
              aria-label="Filter tasks by recurrence"
              onChange={(e) =>
                setTaskRecurrenceFilter(e.target.value as 'all' | TaskRecurrence)
              }
              className="st-select is-paper is-compact"
            >
              <option value="all">Yearly &amp; One-off</option>
              <option value="yearly">Recurring Yearly</option>
              <option value="once">One-off Only</option>
            </select>
          </div>
        )}
      </div>

      {/* VIEW 1: DIRECTORY & DOSSIER */}
      {view === 'directory' && (
        <div className="st-split-4-8">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {filteredPeople.length === 0 ? (
              <div className="st-empty" style={{ padding: '28px 18px' }}>
                <p>
                  {people.length === 0
                    ? 'No contacts added yet.'
                    : 'No contacts match that filter.'}
                </p>
                {people.length === 0 && (
                  <button
                    type="button"
                    onClick={openAddPersonModal}
                    className="st-btn st-btn-primary st-btn-sm"
                    style={{ marginTop: 12 }}
                  >
                    <UserPlus size={14} aria-hidden="true" />
                    <span>Add First Person</span>
                  </button>
                )}
              </div>
            ) : (
              filteredPeople.map(({ person, cadence, openTasks }) => {
                const isSelected = selectedPerson?.id === person.id;
                const cadenceClass =
                  cadence.status === 'overdue'
                    ? 'st-cadence-overdue'
                    : cadence.status === 'due_soon'
                      ? 'st-cadence-soon'
                      : 'st-cadence-healthy';
                return (
                  <button
                    key={person.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setSelectedPersonId(person.id)}
                    className={`st-person-row${isSelected ? ' is-selected' : ''}`}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                      <div className="st-avatar">{initialsOf(person.name)}</div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--studio-ink)' }}>
                          {person.name}
                        </p>
                        {(person.role || person.company) && (
                          <p style={{ fontSize: 12, color: 'var(--studio-ink-secondary)' }}>
                            {person.role}
                            {person.role && person.company ? ' · ' : ''}
                            {person.company}
                          </p>
                        )}
                      </div>
                    </div>

                    <div
                      style={{
                        marginTop: 10,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: 12,
                      }}
                    >
                      <span style={{ color: 'var(--studio-ink-muted)' }}>
                        {CIRCLE_LABELS[person.circle]}
                        {openTasks > 0 && (
                          <span style={{ color: 'var(--studio-indigo)' }}>
                            {' '}
                            · {openTasks} {openTasks === 1 ? 'task' : 'tasks'}
                          </span>
                        )}
                      </span>
                      <span className={`st-mono ${cadenceClass}`}>
                        {cadence.status === 'overdue'
                          ? cadence.daysUntilDue === 0
                            ? 'Due today'
                            : `Overdue ${Math.abs(cadence.daysUntilDue)}d`
                          : `Due in ${cadence.daysUntilDue}d`}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div>
            {!selectedPerson ? (
              <div className="st-empty">
                <Users size={30} style={{ color: 'var(--studio-ink-muted)' }} aria-hidden="true" />
                <p style={{ marginTop: 10 }}>
                  Select a contact or add someone to open their full dossier.
                </p>
              </div>
            ) : (
              <div className="st-card st-card-lg st-stack" style={{ gap: 22 }}>
                {/* Dossier Header */}
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 14,
                    paddingBottom: 18,
                    borderBottom: '1px solid var(--studio-divider)',
                  }}
                >
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 12,
                        color: 'var(--studio-ink-secondary)',
                      }}
                    >
                      <span style={{ fontWeight: 600, color: 'var(--studio-forest)' }}>
                        {CIRCLE_LABELS[selectedPerson.circle]}
                      </span>
                      <span>·</span>
                      <span className="st-mono">Every {selectedPerson.cadenceDays}d</span>
                      {selectedPerson.birthday && (
                        <>
                          <span>·</span>
                          <span className="st-mono">
                            Birthday{' '}
                            {formatMmDd(extractMmDd(selectedPerson.birthday)) ||
                              selectedPerson.birthday}
                          </span>
                        </>
                      )}
                    </div>
                    <h2 style={{ marginTop: 5, fontSize: 26, fontWeight: 600 }}>
                      {selectedPerson.name}
                    </h2>
                    {(selectedPerson.role || selectedPerson.company) && (
                      <p
                        style={{
                          marginTop: 2,
                          fontSize: 14,
                          color: 'var(--studio-ink-secondary)',
                        }}
                      >
                        {selectedPerson.role}
                        {selectedPerson.company
                          ? `${selectedPerson.role ? ' at ' : ''}${selectedPerson.company}`
                          : ''}
                      </p>
                    )}
                    <div
                      style={{
                        marginTop: 8,
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 14,
                        fontSize: 12.5,
                        color: 'var(--studio-ink-muted)',
                      }}
                    >
                      {selectedPerson.location && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <MapPin size={13} aria-hidden="true" />
                          {selectedPerson.location}
                        </span>
                      )}
                      {selectedPerson.email && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <Mail size={13} aria-hidden="true" />
                          {selectedPerson.email}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="st-actions">
                    <button type="button" className="st-btn st-btn-surface st-btn-sm syn-prep" disabled={prepLoading} onClick={() => void prepareCatchup(selectedPerson.id)}>{prepLoading ? 'Preparing…' : 'Catch-Up Prep'}</button>
                    {prepError && <span role="alert">{prepError}</span>}
                    <button
                      type="button"
                      onClick={() => openTouchpointFor(selectedPerson.id)}
                      className="st-btn st-btn-primary st-btn-sm"
                    >
                      <MessageSquarePlus size={14} aria-hidden="true" />
                      <span>Log Catch-up</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openAddTaskModal({ personId: selectedPerson.id })}
                      className="st-btn st-btn-indigo-outline st-btn-sm"
                    >
                      <ListChecks size={14} aria-hidden="true" />
                      <span>Add Task</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openAddEventModal({ personId: selectedPerson.id, kind: 'catchup' })
                      }
                      className="st-btn st-btn-surface st-btn-sm"
                    >
                      <CalendarPlus size={14} aria-hidden="true" />
                      <span>Add Event</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditPersonModal(selectedPerson)}
                      aria-label={`Edit ${selectedPerson.name}`}
                      className="st-icon-btn"
                      style={{ border: '1px solid var(--studio-line)' }}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeletePerson(selectedPerson.id)}
                      aria-label={`Delete ${selectedPerson.name}`}
                      className="st-icon-btn is-danger"
                      style={{ border: '1px solid var(--studio-line)' }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Attached Tasks & Recurring Reminders */}
                <div className="st-card-soft st-stack" style={{ gap: 12 }}>
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div>
                      <h3 style={{ fontSize: 17, fontWeight: 600 }}>
                        Tasks &amp; Recurring Reminders
                      </h3>
                      <p style={{ fontSize: 12, color: 'var(--studio-ink-secondary)' }}>
                        One-off or yearly tasks tied to {selectedPerson.name}&apos;s birthday or a custom date.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => openAddTaskModal({ personId: selectedPerson.id })}
                      className="st-btn st-btn-forest st-btn-xs"
                    >
                      <Plus size={13} aria-hidden="true" />
                      <span>Attach Task</span>
                    </button>
                  </div>

                  {selectedPersonTasks.length === 0 ? (
                    <p style={{ fontSize: 13.5, color: 'var(--studio-ink-muted)' }}>
                      No tasks attached yet. Attach a recurring birthday gift reminder, a call before their birthday, or a one-off follow-up.
                    </p>
                  ) : (
                    <div className="st-list-divider">
                      {selectedPersonTasks.map(({ task, occ }) => {
                        const cd = formatDueCountdown(occ.dueDateKey, todayKey);
                        const scheduleText = describeTaskSchedule(task, selectedPerson, occ);
                        return (
                          <div
                            key={task.id}
                            style={{
                              padding: '10px 0',
                              display: 'flex',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 12,
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: 10,
                                minWidth: 0,
                              }}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  void handleToggleTaskCompletion(
                                    selectedPerson,
                                    task,
                                    occ.cycleYear,
                                  )
                                }
                                aria-label={
                                  occ.completedThisCycle
                                    ? `Mark ${task.title} incomplete`
                                    : task.recurrence === 'yearly'
                                      ? `Complete ${task.title} for ${occ.cycleYear}`
                                      : `Complete ${task.title}`
                                }
                                className={`st-check-box${occ.completedThisCycle ? ' is-done' : ''}`}
                              >
                                {occ.completedThisCycle && <Check size={13} aria-hidden="true" />}
                              </button>
                              <div style={{ minWidth: 0 }}>
                                <p
                                  className={occ.completedThisCycle ? 'st-done-text' : ''}
                                  style={{ fontSize: 14, fontWeight: 500 }}
                                >
                                  {task.title}
                                </p>
                                <p
                                  style={{
                                    marginTop: 2,
                                    fontSize: 12,
                                    color: 'var(--studio-ink-secondary)',
                                  }}
                                >
                                  {scheduleText}
                                  {occ.completedThisCycle &&
                                    task.recurrence === 'yearly' &&
                                    occ.nextDueDateKey && (
                                      <span style={{ color: 'var(--studio-sage)' }}>
                                        {' '}
                                        · Done for {occ.cycleYear} (next due{' '}
                                        {formatShortDateWithYear(occ.nextDueDateKey)})
                                      </span>
                                    )}
                                </p>
                                {task.notes && (
                                  <p
                                    style={{
                                      marginTop: 2,
                                      fontSize: 12,
                                      color: 'var(--studio-ink-muted)',
                                    }}
                                  >
                                    {task.notes}
                                  </p>
                                )}
                              </div>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              {!occ.completedThisCycle && (
                                <div style={{ textAlign: 'right' }}>
                                  <p
                                    className={`st-mono${cd.urgent ? ' st-urgent' : ''}`}
                                    style={{ fontSize: 12 }}
                                  >
                                    {formatShortDate(occ.dueDateKey)}
                                  </p>
                                  <p
                                    className="st-mono"
                                    style={{ fontSize: 11, color: 'var(--studio-ink-muted)' }}
                                  >
                                    {cd.label}
                                  </p>
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  void handleToggleTaskCompletion(
                                    selectedPerson,
                                    task,
                                    occ.cycleYear,
                                  )
                                }
                                className="st-btn st-btn-surface st-btn-xs"
                              >
                                {occ.completedThisCycle
                                  ? 'Undo'
                                  : task.recurrence === 'yearly'
                                    ? `Done for ${occ.cycleYear}`
                                    : 'Complete'}
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditTaskModal(selectedPerson, task)}
                                aria-label={`Edit task ${task.title}`}
                                className="st-icon-btn"
                              >
                                <Pencil size={13} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteTask(selectedPerson, task.id)}
                                aria-label={`Delete task ${task.title}`}
                                className="st-icon-btn is-danger"
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Ask About Next & Origin */}
                <div className="st-grid-2">
                  <div
                    style={{
                      background: 'var(--studio-cream)',
                      borderRadius: 14,
                      padding: 16,
                    }}
                  >
                    <label htmlFor="person-ask-next" className="st-eyebrow is-forest">
                      Ask About Next Time
                    </label>
                    <textarea
                      id="person-ask-next"
                      rows={3}
                      value={selectedPerson.askAboutNext}
                      onChange={(e) =>
                        void onUpdatePerson(
                          { ...selectedPerson, askAboutNext: e.target.value },
                          false,
                        )
                      }
                      placeholder="What should you follow up on during your next conversation?"
                      className="st-textarea"
                      style={{ marginTop: 8, background: 'var(--studio-paper)' }}
                    />
                  </div>

                  <div className="st-card-soft st-stack" style={{ gap: 12 }}>
                    <div>
                      <span className="st-eyebrow">How We Met</span>
                      <p style={{ marginTop: 5, fontSize: 13.5 }}>
                        {selectedPerson.howWeMet || 'Add context on how you connected.'}
                      </p>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 12,
                        paddingTop: 10,
                        borderTop: '1px solid var(--studio-divider)',
                        fontSize: 12,
                      }}
                    >
                      <label
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          color: 'var(--studio-ink-secondary)',
                        }}
                      >
                        <span>Cadence (days)</span>
                        <input
                          type="number"
                          min={1}
                          max={3650}
                          value={selectedPerson.cadenceDays}
                          onChange={(e) =>
                            void onUpdatePerson(
                              {
                                ...selectedPerson,
                                cadenceDays: Math.max(1, Number(e.target.value) || 30),
                              },
                              true,
                            )
                          }
                          className="st-input is-paper st-mono"
                          style={{ width: 70, padding: '4px 8px', fontSize: 12 }}
                        />
                      </label>
                      <label
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          color: 'var(--studio-ink-secondary)',
                        }}
                      >
                        <span>Birthday (MM-DD)</span>
                        <input
                          type="text"
                          value={selectedPerson.birthday}
                          placeholder="01-14"
                          onChange={(e) =>
                            void onUpdatePerson(
                              { ...selectedPerson, birthday: e.target.value },
                              false,
                            )
                          }
                          className="st-input is-paper st-mono"
                          style={{ width: 96, padding: '4px 8px', fontSize: 12 }}
                        />
                      </label>
                    </div>
                  </div>
                </div>

                {/* Remembered Details & Gifts / Key Dates */}
                <div className="st-grid-2">
                  <div>
                    <h3 style={{ fontSize: 17, fontWeight: 600 }}>Remembered Details</h3>
                    <ul
                      style={{
                        listStyle: 'none',
                        padding: 0,
                        margin: '10px 0 0',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7,
                      }}
                    >
                      {selectedPerson.facts.map((fact, idx) => (
                        <li
                          key={`${fact}-${idx}`}
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            justifyContent: 'space-between',
                            gap: 8,
                            background: 'var(--studio-paper-warm)',
                            borderRadius: 9,
                            padding: '8px 11px',
                            fontSize: 13.5,
                          }}
                        >
                          <span>{fact}</span>
                          <button
                            type="button"
                            onClick={() => void handleRemoveFact(idx)}
                            aria-label="Remove detail"
                            className="st-icon-btn is-danger"
                            style={{ padding: 2 }}
                          >
                            <X size={13} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                    <form
                      onSubmit={handleAddFact}
                      style={{ display: 'flex', gap: 8, marginTop: 10 }}
                    >
                      <input
                        type="text"
                        value={newFact}
                        onChange={(e) => setNewFact(e.target.value)}
                        aria-label="Add a detail to remember"
                        placeholder="Add a detail to remember..."
                        className="st-input is-paper"
                        style={{ flex: 1, padding: '6px 10px', fontSize: 13 }}
                      />
                      <button type="submit" className="st-btn st-btn-surface st-btn-xs">
                        Add
                      </button>
                    </form>
                  </div>

                  <div className="st-stack" style={{ gap: 18 }}>
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <h3 style={{ fontSize: 17, fontWeight: 600 }}>Gift Ideas</h3>
                        <span style={{ fontSize: 11.5, color: 'var(--studio-ink-muted)' }}>
                          Click status to cycle
                        </span>
                      </div>
                      <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 7 }}>
                        {selectedPerson.gifts.map((gift) => (
                          <div
                            key={gift.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              background: 'var(--studio-paper-warm)',
                              borderRadius: 9,
                              padding: '8px 11px',
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <p style={{ fontSize: 13.5, fontWeight: 500 }}>{gift.title}</p>
                              <p style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                                {gift.occasion}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCycleGiftStatus(selectedPerson, gift.id)}
                              className="st-link-btn st-mono"
                              style={{ textTransform: 'uppercase', fontSize: 11.5 }}
                            >
                              {gift.status}
                            </button>
                          </div>
                        ))}
                      </div>
                      <form
                        onSubmit={handleAddGift}
                        style={{ display: 'flex', gap: 6, marginTop: 10 }}
                      >
                        <input
                          type="text"
                          value={newGiftTitle}
                          onChange={(e) => setNewGiftTitle(e.target.value)}
                          aria-label="Gift idea"
                          placeholder="Gift idea..."
                          className="st-input is-paper"
                          style={{ flex: 1, padding: '6px 9px', fontSize: 12.5 }}
                        />
                        <input
                          type="text"
                          value={newGiftOccasion}
                          onChange={(e) => setNewGiftOccasion(e.target.value)}
                          aria-label="Gift occasion"
                          placeholder="Occasion"
                          className="st-input is-paper"
                          style={{ width: 110, padding: '6px 9px', fontSize: 12.5 }}
                        />
                        <button type="submit" className="st-btn st-btn-surface st-btn-xs">
                          Add
                        </button>
                      </form>
                    </div>

                    <div>
                      <h3 style={{ fontSize: 17, fontWeight: 600 }}>Key Dates &amp; Milestones</h3>
                      <div className="st-list-divider" style={{ marginTop: 8 }}>
                        {selectedPersonEvents.map((ev) => (
                          <div
                            key={ev.id}
                            style={{
                              padding: '6px 0',
                              display: 'flex',
                              justifyContent: 'space-between',
                              gap: 8,
                              fontSize: 13.5,
                            }}
                          >
                            <span>{ev.title}</span>
                            <span
                              className="st-mono"
                              style={{ fontSize: 12, color: 'var(--studio-ink-secondary)' }}
                            >
                              {formatShortDate(ev.date)}
                            </span>
                          </div>
                        ))}
                        {selectedPerson.milestones.map((ms) => (
                          <div
                            key={ms.id}
                            style={{
                              padding: '6px 0',
                              display: 'flex',
                              justifyContent: 'space-between',
                              gap: 8,
                              fontSize: 13.5,
                              color: 'var(--studio-ink-secondary)',
                            }}
                          >
                            <span>{ms.title}</span>
                            <span className="st-mono" style={{ fontSize: 12 }}>
                              {formatShortDate(ms.date)}
                            </span>
                          </div>
                        ))}
                      </div>
                      <form
                        onSubmit={handleAddMilestone}
                        style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}
                      >
                        <input
                          type="text"
                          value={newMilestoneTitle}
                          onChange={(e) => setNewMilestoneTitle(e.target.value)}
                          aria-label="Milestone title"
                          placeholder="Add date/milestone..."
                          className="st-input is-paper"
                          style={{ flex: 1, minWidth: 120, padding: '6px 9px', fontSize: 12.5 }}
                        />
                        <input
                          type="date"
                          value={newMilestoneDate}
                          onChange={(e) => setNewMilestoneDate(e.target.value)}
                          aria-label="Milestone date"
                          className="st-input is-paper st-mono"
                          style={{ width: 'auto', padding: '6px 8px', fontSize: 12 }}
                        />
                        <button type="submit" className="st-btn st-btn-surface st-btn-xs">
                          Add
                        </button>
                      </form>
                    </div>
                  </div>
                </div>

                {/* Conversation Log */}
                <div style={{ paddingTop: 16, borderTop: '1px solid var(--studio-divider)' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <h3 style={{ fontSize: 17, fontWeight: 600 }}>Conversation Log</h3>
                    <span className="st-mono" style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                      Last contact: {formatShortDate(selectedPerson.lastContacted)}
                    </span>
                  </div>

                  {selectedInteractions.length === 0 ? (
                    <p
                      style={{
                        marginTop: 8,
                        fontSize: 13.5,
                        color: 'var(--studio-ink-muted)',
                      }}
                    >
                      No logged interactions yet. Record your next call, coffee, or dinner.
                    </p>
                  ) : (
                    <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {selectedInteractions.map((inter) => (
                        <div key={inter.id} className="st-card-soft" style={{ padding: 14 }}>
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              fontSize: 12,
                              color: 'var(--studio-ink-muted)',
                            }}
                          >
                            <span style={{ fontWeight: 600, color: 'var(--studio-forest)' }}>
                              {CHANNEL_LABELS[inter.channel]}
                            </span>
                            <span className="st-mono">{formatShortDate(inter.date)}</span>
                          </div>
                          <p style={{ marginTop: 6, fontSize: 14 }}>{inter.summary}</p>
                          {inter.followUp && (
                            <p
                              style={{
                                marginTop: 6,
                                fontSize: 12.5,
                                color: 'var(--studio-ink-secondary)',
                              }}
                            >
                              Next: {inter.followUp}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* VIEW 2: ALL PERSON TASKS */}
      {view === 'tasks' && (
        <section className="st-card st-card-lg">
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              paddingBottom: 14,
              borderBottom: '1px solid var(--studio-divider)',
            }}
          >
            <div>
              <h2 style={{ fontSize: 21, fontWeight: 600 }}>People Tasks</h2>
              <p style={{ marginTop: 2, fontSize: 12.5, color: 'var(--studio-ink-secondary)' }}>
                Attach one-off actions or yearly recurring reminders tied to birthdays and check them off for the current year.
              </p>
            </div>
            <button
              type="button"
              disabled={people.length === 0}
              onClick={() => openAddTaskModal()}
              className="st-btn st-btn-primary st-btn-sm"
            >
              <Plus size={14} aria-hidden="true" />
              <span>Attach Task</span>
            </button>
          </div>

          {filteredAllTasks.length === 0 ? (
            <div style={{ padding: '36px 12px', textAlign: 'center' }}>
              <CheckSquare size={26} style={{ color: 'var(--studio-ink-muted)' }} aria-hidden="true" />
              <p style={{ marginTop: 8, fontSize: 14, color: 'var(--studio-ink-secondary)' }}>
                {taskStatusFilter === 'open'
                  ? 'All caught up — no open tasks right now.'
                  : 'No tasks match this filter.'}
              </p>
            </div>
          ) : (
            <div className="st-list-divider" style={{ marginTop: 6 }}>
              {filteredAllTasks.map(({ person, task, occ }) => {
                const cd = formatDueCountdown(occ.dueDateKey, todayKey);
                const scheduleText = describeTaskSchedule(task, person, occ);
                return (
                  <div
                    key={`${person.id}-${task.id}`}
                    style={{
                      padding: '14px 0',
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0 }}>
                      <button
                        type="button"
                        onClick={() =>
                          void handleToggleTaskCompletion(person, task, occ.cycleYear)
                        }
                        aria-label={
                          occ.completedThisCycle
                            ? `Mark ${task.title} incomplete`
                            : `Complete ${task.title}`
                        }
                        className={`st-check-box${occ.completedThisCycle ? ' is-done' : ''}`}
                      >
                        {occ.completedThisCycle && <Check size={13} aria-hidden="true" />}
                      </button>
                      <div style={{ minWidth: 0 }}>
                        <p
                          className={occ.completedThisCycle ? 'st-done-text' : ''}
                          style={{ fontSize: 14, fontWeight: 500 }}
                        >
                          {task.title}
                        </p>
                        <p
                          style={{
                            marginTop: 2,
                            fontSize: 12,
                            color: 'var(--studio-ink-secondary)',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPersonId(person.id);
                              setView('directory');
                            }}
                            className="st-link-btn is-forest"
                            style={{ fontSize: 12 }}
                          >
                            {person.name}
                          </button>
                          <span> · {scheduleText}</span>
                          {occ.completedThisCycle &&
                            task.recurrence === 'yearly' &&
                            occ.nextDueDateKey && (
                              <span style={{ color: 'var(--studio-sage)' }}>
                                {' '}
                                · Completed for {occ.cycleYear} (next:{' '}
                                {formatShortDateWithYear(occ.nextDueDateKey)})
                              </span>
                            )}
                        </p>
                        {task.notes && (
                          <p
                            style={{
                              marginTop: 3,
                              fontSize: 12,
                              color: 'var(--studio-ink-muted)',
                            }}
                          >
                            {task.notes}
                          </p>
                        )}
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      {!occ.completedThisCycle && (
                        <div style={{ textAlign: 'right' }}>
                          <p
                            className={`st-mono${cd.urgent ? ' st-urgent' : ''}`}
                            style={{ fontSize: 12 }}
                          >
                            {formatShortDate(occ.dueDateKey)}
                          </p>
                          <p
                            className="st-mono"
                            style={{ fontSize: 11, color: 'var(--studio-ink-muted)' }}
                          >
                            {cd.label}
                          </p>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void handleToggleTaskCompletion(person, task, occ.cycleYear)
                        }
                        className={`st-btn st-btn-xs ${
                          occ.completedThisCycle ? 'st-btn-ghost' : 'st-btn-forest'
                        }`}
                      >
                        {occ.completedThisCycle
                          ? 'Undo'
                          : task.recurrence === 'yearly'
                            ? `Complete for ${occ.cycleYear}`
                            : 'Complete'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditTaskModal(person, task)}
                        aria-label={`Edit task ${task.title}`}
                        className="st-icon-btn"
                      >
                        <Pencil size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteTask(person, task.id)}
                        aria-label={`Delete task ${task.title}`}
                        className="st-icon-btn is-danger"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* VIEW 3: REACH-OUT RADAR */}
      {view === 'radar' && (
        <div className="st-grid-3">
          {enrichedPeople.length === 0 ? (
            <div className="st-empty" style={{ gridColumn: '1 / -1' }}>
              No contacts on your Reach-Out Radar yet.
            </div>
          ) : (
            enrichedPeople.map(({ person, cadence }) => {
              const cadenceClass =
                cadence.status === 'overdue'
                  ? 'st-cadence-overdue'
                  : cadence.status === 'due_soon'
                    ? 'st-cadence-soon'
                    : 'st-cadence-healthy';
              return (
                <div
                  key={person.id}
                  className="st-card"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 16,
                  }}
                >
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 12,
                        color: 'var(--studio-ink-secondary)',
                      }}
                    >
                      <span>{CIRCLE_LABELS[person.circle]}</span>
                      <span className={`st-mono ${cadenceClass}`}>
                        {cadence.status === 'overdue'
                          ? cadence.daysUntilDue === 0
                            ? 'Due today'
                            : `Overdue ${Math.abs(cadence.daysUntilDue)}d`
                          : `Due in ${cadence.daysUntilDue}d`}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPersonId(person.id);
                        setView('directory');
                      }}
                      className="st-display"
                      style={{
                        marginTop: 8,
                        fontSize: 19,
                        fontWeight: 600,
                        textAlign: 'left',
                      }}
                    >
                      {person.name}
                    </button>
                    <p style={{ fontSize: 12, color: 'var(--studio-ink-muted)', marginTop: 2 }}>
                      {person.role ? `${person.role} · ` : ''}
                      Last spoken {formatShortDate(person.lastContacted)}
                    </p>
                    {person.askAboutNext && (
                      <p
                        className="st-clamp-3"
                        style={{ marginTop: 10, fontSize: 13.5, color: '#3f4554' }}
                      >
                        “{person.askAboutNext}”
                      </p>
                    )}
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      gap: 8,
                      paddingTop: 12,
                      borderTop: '1px solid var(--studio-divider)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => openTouchpointFor(person.id)}
                      className="st-btn st-btn-primary st-btn-sm"
                      style={{ flex: 1 }}
                    >
                      Log Catch-up
                    </button>
                    <button
                      type="button"
                      onClick={() => openAddTaskModal({ personId: person.id })}
                      className="st-btn st-btn-surface st-btn-sm"
                    >
                      + Task
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* VIEW 4: EVENTS & GIFTS */}
      {view === 'events' && (
        <div className="st-split-7-5">
          <section className="st-card">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: 12,
                borderBottom: '1px solid var(--studio-divider)',
              }}
            >
              <h2 style={{ fontSize: 19, fontWeight: 600 }}>
                All Scheduled Events &amp; Birthdays
              </h2>
              <button
                type="button"
                onClick={() => openAddEventModal()}
                className="st-btn st-btn-forest st-btn-xs"
              >
                <Plus size={13} aria-hidden="true" />
                <span>Add Event</span>
              </button>
            </div>

            {events.length === 0 ? (
              <p
                style={{
                  padding: '28px 0',
                  textAlign: 'center',
                  fontSize: 13.5,
                  color: 'var(--studio-ink-muted)',
                }}
              >
                No events saved yet. Add birthdays, dinners, or check-ins.
              </p>
            ) : (
              <div className="st-list-divider" style={{ marginTop: 8 }}>
                {[...events]
                  .sort((a, b) => a.date.localeCompare(b.date))
                  .map((ev) => {
                    const linkedPerson =
                      ev.personId !== null ? peopleById[ev.personId] : null;
                    return (
                      <div
                        key={ev.id}
                        style={{
                          padding: '12px 0',
                          display: 'flex',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 12,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                          <span
                            className={`st-ev-bar st-ev-${ev.kind}`}
                            style={{ marginTop: 5 }}
                          />
                          <div>
                            <p style={{ fontSize: 14, fontWeight: 600 }}>{ev.title}</p>
                            <p
                              style={{
                                marginTop: 2,
                                fontSize: 12,
                                color: 'var(--studio-ink-secondary)',
                              }}
                            >
                              <span className="st-mono">{formatShortDate(ev.date)}</span>
                              <span> · {formatTime12h(ev.time)}</span>
                              <span> · {EVENT_KIND_LABELS[ev.kind]}</span>
                              {ev.recurringYearly && <span> · Yearly</span>}
                              {linkedPerson && <span> · {linkedPerson.name}</span>}
                            </p>
                            {ev.notes && (
                              <p
                                style={{
                                  marginTop: 4,
                                  fontSize: 12,
                                  color: 'var(--studio-ink-muted)',
                                }}
                              >
                                {ev.notes}
                              </p>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <button
                            type="button"
                            onClick={() => openEditEventModal(ev)}
                            className="st-link-btn"
                            style={{ fontSize: 12 }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDeleteEvent(ev.id)}
                            aria-label={`Delete event ${ev.title}`}
                            className="st-icon-btn is-danger"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </section>

          <section className="st-card">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: 12,
                borderBottom: '1px solid var(--studio-divider)',
              }}
            >
              <h2 style={{ fontSize: 19, fontWeight: 600 }}>Gift Ledger</h2>
              <Gift size={16} style={{ color: 'var(--studio-amber)' }} aria-hidden="true" />
            </div>
            <div className="st-list-divider" style={{ marginTop: 8 }}>
              {allGiftsLedger.length === 0 ? (
                <p
                  style={{
                    padding: '28px 0',
                    textAlign: 'center',
                    fontSize: 13.5,
                    color: 'var(--studio-ink-muted)',
                  }}
                >
                  No gift ideas logged yet.
                </p>
              ) : (
                allGiftsLedger.map(({ person, gift }) => (
                  <div
                    key={`${person.id}-${gift.id}`}
                    style={{
                      padding: '11px 0',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontSize: 14, fontWeight: 500 }}>{gift.title}</p>
                      <p style={{ fontSize: 12, color: 'var(--studio-ink-muted)' }}>
                        For {person.name} · {gift.occasion}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCycleGiftStatus(person, gift.id)}
                      className="st-link-btn st-mono"
                      style={{ textTransform: 'uppercase', fontSize: 11.5 }}
                    >
                      {gift.status}
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* ================================================================= */}
      {/* APPLE-CALENDAR-STYLE NEXT 2 WEEKS MODAL                           */}
      {/* ================================================================= */}
      {showCalendarModal && (
        <div
          className="st-backdrop"
          onClick={() => setShowCalendarModal(false)}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="People 2-Week Calendar"
            onClick={(e) => e.stopPropagation()}
            className="st-modal is-calendar"
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                padding: '16px 22px',
                borderBottom: '1px solid var(--studio-line)',
              }}
            >
              <div>
                <p className="st-eyebrow is-sage">People Calendar · 2-Week View</p>
                <h2 style={{ fontSize: 22, fontWeight: 600, marginTop: 2 }}>
                  {calendarGridData.rangeLabel}
                </h2>
              </div>

              <div className="st-actions">
                <div className="st-segmented">
                  <button
                    type="button"
                    aria-label="Previous 2 weeks"
                    onClick={() => setCalendarWindowOffset((o) => o - 1)}
                    className="st-seg-btn"
                  >
                    <ChevronLeft size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCalendarWindowOffset(0);
                      setCalendarSelectedDate(todayKey);
                    }}
                    className="st-seg-btn"
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    aria-label="Next 2 weeks"
                    onClick={() => setCalendarWindowOffset((o) => o + 1)}
                    className="st-seg-btn"
                  >
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={people.length === 0}
                  onClick={() => openAddTaskModal({ date: calendarSelectedDate })}
                  className="st-btn st-btn-indigo-outline st-btn-xs"
                >
                  <ListChecks size={13} aria-hidden="true" />
                  <span>Add Task</span>
                </button>
                <button
                  type="button"
                  onClick={() => openAddEventModal({ date: calendarSelectedDate })}
                  className="st-btn st-btn-forest st-btn-xs"
                >
                  <CalendarPlus size={13} aria-hidden="true" />
                  <span>Add Event</span>
                </button>
                <button
                  type="button"
                  aria-label="Close calendar"
                  onClick={() => setShowCalendarModal(false)}
                  className="st-icon-btn"
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="st-cal-body">
              <div className="st-cal-grid-pane">
                <div className="st-cal-weekdays">
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((dow) => (
                    <div key={dow} className="st-cal-weekday">
                      {dow}
                    </div>
                  ))}
                </div>
                <div className="st-cal-cells">
                  {calendarGridData.cells.map((cell) => {
                    const dayItems = calendarGridData.agendaByDate[cell.dateKey] ?? [];
                    const isSelected = calendarSelectedDate === cell.dateKey;
                    return (
                      <button
                        key={cell.dateKey}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => setCalendarSelectedDate(cell.dateKey)}
                        className={`st-cal-cell${
                          isSelected ? ' is-selected' : !cell.inWindow ? ' is-out' : ''
                        }`}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 4,
                          }}
                        >
                          <span className="st-mono" style={{ fontSize: 12, fontWeight: 600 }}>
                            {cell.isFirstOfMonth || cell.isToday
                              ? `${cell.monthShort} ${cell.dayNum}`
                              : cell.dayNum}
                          </span>
                          {cell.isToday && (
                            <span
                              style={{
                                fontSize: 10,
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                color: isSelected ? 'rgba(255,255,255,0.9)' : 'var(--studio-sage)',
                              }}
                            >
                              Today
                            </span>
                          )}
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: 6 }}>
                          {dayItems.slice(0, 2).map((item) => (
                            <div
                              key={item.id}
                              className="st-cal-chip"
                              style={{
                                opacity: item.taskRef?.completed ? 0.6 : 1,
                                textDecoration: item.taskRef?.completed ? 'line-through' : 'none',
                              }}
                            >
                              <span
                                className={`st-ev-bar st-ev-${item.kind}`}
                                style={{
                                  height: 8,
                                  width: 3,
                                  background: isSelected ? '#ffffff' : undefined,
                                }}
                              />
                              <span>{item.title}</span>
                            </div>
                          ))}
                          {dayItems.length > 2 && (
                            <span className="st-mono" style={{ fontSize: 10, opacity: 0.78 }}>
                              +{dayItems.length - 2} more
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="st-cal-agenda-pane">
                <div>
                  <div style={{ paddingBottom: 12, borderBottom: '1px solid var(--studio-line)' }}>
                    <p
                      className="st-mono"
                      style={{ fontSize: 12, color: 'var(--studio-ink-secondary)' }}
                    >
                      {calendarSelectedDate}
                    </p>
                    <h3 style={{ fontSize: 19, fontWeight: 600, marginTop: 2 }}>
                      {formatFullDate(calendarSelectedDate)}
                    </h3>
                  </div>

                  {selectedDayAgenda.length === 0 ? (
                    <div style={{ padding: '36px 8px', textAlign: 'center' }}>
                      <Sparkles size={22} style={{ color: '#a39b8b' }} aria-hidden="true" />
                      <p
                        style={{
                          marginTop: 8,
                          fontSize: 13.5,
                          color: 'var(--studio-ink-secondary)',
                        }}
                      >
                        Open day — nothing scheduled yet.
                      </p>
                    </div>
                  ) : (
                    <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {selectedDayAgenda.map((item) => (
                        <div key={item.id} className="st-card-soft" style={{ padding: 13 }}>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              fontSize: 12,
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              <span className={`st-ev-bar st-ev-${item.kind}`} />
                              <span className={`st-ev-text-${item.kind}`} style={{ fontWeight: 600 }}>
                                {item.kind === 'cadence'
                                  ? 'Suggested Reach-Out'
                                  : item.kind === 'task'
                                    ? item.taskRef?.task.recurrence === 'yearly'
                                      ? `Yearly Task (${item.taskRef.cycleYear})`
                                      : 'Person Task'
                                    : EVENT_KIND_LABELS[item.kind]}
                              </span>
                            </span>
                            <span
                              className="st-mono"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                color: 'var(--studio-ink-secondary)',
                              }}
                            >
                              <Clock size={12} aria-hidden="true" />
                              {formatTime12h(item.time)}
                            </span>
                          </div>

                          <div
                            style={{
                              marginTop: 7,
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: 8,
                            }}
                          >
                            {item.taskRef && (
                              <button
                                type="button"
                                aria-label="Toggle task completion"
                                onClick={() =>
                                  void handleToggleTaskCompletion(
                                    item.taskRef!.person,
                                    item.taskRef!.task,
                                    item.taskRef!.cycleYear,
                                  )
                                }
                                className={`st-check-box${item.taskRef.completed ? ' is-done' : ''}`}
                                style={{ width: 17, height: 17 }}
                              >
                                {item.taskRef.completed && <Check size={11} aria-hidden="true" />}
                              </button>
                            )}
                            <p
                              className={item.taskRef?.completed ? 'st-done-text' : ''}
                              style={{ fontSize: 13.5, fontWeight: 600 }}
                            >
                              {item.title}
                            </p>
                          </div>

                          {item.notes && (
                            <p
                              style={{
                                marginTop: 5,
                                fontSize: 12,
                                color: 'var(--studio-ink-secondary)',
                              }}
                            >
                              {item.notes}
                            </p>
                          )}

                          <div
                            style={{
                              marginTop: 10,
                              paddingTop: 8,
                              borderTop: '1px solid var(--studio-divider)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            {item.personId !== null && item.personName ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedPersonId(item.personId);
                                  setView('directory');
                                  setShowCalendarModal(false);
                                }}
                                className="st-link-btn is-forest"
                                style={{ fontSize: 12 }}
                              >
                                Open {item.personName} →
                              </button>
                            ) : (
                              <span />
                            )}

                            {item.eventRef && (
                              <div style={{ display: 'flex', gap: 10 }}>
                                <button
                                  type="button"
                                  onClick={() => openEditEventModal(item.eventRef!)}
                                  className="st-link-btn"
                                  style={{ fontSize: 12 }}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void onDeleteEvent(item.eventRef!.id)}
                                  className="st-link-btn is-coral"
                                  style={{ fontSize: 12 }}
                                >
                                  Remove
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => openAddEventModal({ date: calendarSelectedDate })}
                    className="st-btn st-btn-forest st-btn-sm"
                    style={{ flex: 1 }}
                  >
                    <CalendarPlus size={14} aria-hidden="true" />
                    <span>Event on {formatShortDate(calendarSelectedDate)}</span>
                  </button>
                  <button
                    type="button"
                    disabled={people.length === 0}
                    onClick={() => openAddTaskModal({ date: calendarSelectedDate })}
                    className="st-btn st-btn-indigo-outline st-btn-sm"
                  >
                    <ListChecks size={14} aria-hidden="true" />
                    <span>+ Task</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ADD / EDIT PERSON TASK MODAL */}
      {showTaskModal && (
        <div
          className="st-backdrop"
          onClick={() => setShowTaskModal(false)}
          role="presentation"
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label={editingTaskId ? 'Edit Person Task' : 'Attach Task to Person'}
            onSubmit={handleSaveTask}
            onClick={(e) => e.stopPropagation()}
            className="st-modal"
          >
            <div className="st-modal-header">
              <h2 className="st-modal-title">
                {editingTaskId ? 'Edit Person Task' : 'Attach Task to Person'}
              </h2>
              <button
                type="button"
                aria-label="Close Task dialog"
                onClick={() => setShowTaskModal(false)}
                className="st-icon-btn"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            {!editingTaskId && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {[
                  {
                    label: 'Buy birthday gift (14d before)',
                    title: (name: string) => `Buy ${name.split(' ')[0]} a birthday present`,
                    rec: 'yearly' as const,
                    anc: 'birthday' as const,
                    days: 14,
                  },
                  {
                    label: 'Call on/before birthday',
                    title: (name: string) =>
                      `Call ${name.split(' ')[0]} on or before their birthday`,
                    rec: 'yearly' as const,
                    anc: 'birthday' as const,
                    days: 0,
                  },
                  {
                    label: 'One-off follow-up',
                    title: (name: string) => `Follow up with ${name.split(' ')[0]}`,
                    rec: 'once' as const,
                    anc: 'custom_date' as const,
                    days: 0,
                  },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      const p = tkPersonId ? peopleById[Number(tkPersonId)] : undefined;
                      setTkTitle(p ? preset.title(p.name) : preset.label);
                      setTkRecurrence(preset.rec);
                      setTkAnchor(preset.anc);
                      setTkDaysBefore(preset.days);
                    }}
                    className="st-btn st-btn-ghost st-btn-xs"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}

            <div>
              <label htmlFor="tk-person" className="st-field-label">
                Person *
              </label>
              <select
                id="tk-person"
                required
                value={tkPersonId}
                onChange={(e) => {
                  const pid = e.target.value;
                  setTkPersonId(pid);
                  setTkBirthdayOverride(pid ? (peopleById[Number(pid)]?.birthday ?? '') : '');
                }}
                className="st-select"
              >
                {people.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                    {p.birthday
                      ? ` (Birthday: ${formatMmDd(extractMmDd(p.birthday)) || p.birthday})`
                      : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tk-title" className="st-field-label">
                Task *
              </label>
              <input
                id="tk-title"
                type="text"
                required
                value={tkTitle}
                onChange={(e) => setTkTitle(e.target.value)}
                placeholder="e.g. Buy birthday present, Call on or before birthday..."
                className="st-input"
              />
            </div>

            <div className="st-form-row-2">
              <div>
                <span className="st-field-label">Frequency</span>
                <div className="st-form-row-2" style={{ gap: 6 }}>
                  {(
                    [
                      { id: 'yearly', label: 'Yearly' },
                      { id: 'once', label: 'One-off' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={tkRecurrence === opt.id}
                      onClick={() => setTkRecurrence(opt.id)}
                      className={`st-btn st-btn-xs ${
                        tkRecurrence === opt.id ? 'st-btn-forest' : 'st-btn-ghost'
                      }`}
                    >
                      {opt.id === 'yearly' && <Repeat size={13} aria-hidden="true" />}
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="st-field-label">Timing Anchor</span>
                <div className="st-form-row-2" style={{ gap: 6 }}>
                  {(
                    [
                      { id: 'birthday', label: 'Birthday' },
                      { id: 'custom_date', label: 'Specific Date' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={tkAnchor === opt.id}
                      onClick={() => setTkAnchor(opt.id)}
                      className={`st-btn st-btn-xs ${
                        tkAnchor === opt.id ? 'st-btn-primary' : 'st-btn-ghost'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {tkAnchor === 'birthday' ? (
              <div
                style={{
                  background: 'var(--studio-cream)',
                  borderRadius: 12,
                  padding: 14,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {tkPersonId &&
                  peopleById[Number(tkPersonId)] &&
                  !peopleById[Number(tkPersonId)].birthday && (
                    <div>
                      <label htmlFor="tk-bday" className="st-field-label" style={{ color: 'var(--studio-amber)' }}>
                        Set {peopleById[Number(tkPersonId)].name}&apos;s Birthday (MM-DD)
                      </label>
                      <input
                        id="tk-bday"
                        type="text"
                        value={tkBirthdayOverride}
                        onChange={(e) => setTkBirthdayOverride(e.target.value)}
                        placeholder="e.g. 04-18"
                        className="st-input is-paper st-mono"
                        style={{ width: 140 }}
                      />
                    </div>
                  )}

                <div>
                  <span className="st-field-label">
                    When is this task due relative to their birthday?
                  </span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    {[
                      { days: 0, label: 'On / before day' },
                      { days: 3, label: '3d before' },
                      { days: 7, label: '7d before' },
                      { days: 14, label: '14d before' },
                    ].map((preset) => (
                      <button
                        key={preset.days}
                        type="button"
                        onClick={() => setTkDaysBefore(preset.days)}
                        className={`st-btn st-btn-xs ${
                          tkDaysBefore === preset.days ? 'st-btn-forest' : 'st-btn-surface'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <input
                        type="number"
                        aria-label="Days before birthday"
                        min={0}
                        max={90}
                        value={tkDaysBefore}
                        onChange={(e) =>
                          setTkDaysBefore(Math.max(0, Math.min(90, Number(e.target.value) || 0)))
                        }
                        className="st-input is-paper st-mono"
                        style={{ width: 62, padding: '4px 8px', fontSize: 12 }}
                      />
                      <span style={{ fontSize: 12, color: 'var(--studio-ink-secondary)' }}>
                        days before
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div>
                <label htmlFor="tk-due-date" className="st-field-label">
                  {tkRecurrence === 'yearly' ? 'Annual Date (Month & Day)' : 'Due Date'} *
                </label>
                <input
                  id="tk-due-date"
                  type="date"
                  required
                  value={tkDueDate}
                  onChange={(e) => setTkDueDate(e.target.value)}
                  className="st-input st-mono"
                />
              </div>
            )}

            {taskModalPreview && (
              <div className="st-card-soft" style={{ padding: '10px 14px', fontSize: 12.5 }}>
                {taskModalPreview.missingBirthday ? (
                  <span style={{ color: 'var(--studio-amber)' }}>
                    Enter a birthday (MM-DD) above so this task stays synced to their birthday automatically.
                  </span>
                ) : (
                  <span style={{ color: 'var(--studio-forest)' }}>
                    Next due{' '}
                    <strong className="st-mono">
                      {formatShortDateWithYear(taskModalPreview.dueDateKey)}
                    </strong>
                    {tkRecurrence === 'yearly'
                      ? ` (cycle ${taskModalPreview.cycleYear} · repeats every year)`
                      : ' (one-off task)'}
                  </span>
                )}
              </div>
            )}

            <div>
              <label htmlFor="tk-notes" className="st-field-label">
                Notes (optional)
              </label>
              <input
                id="tk-notes"
                type="text"
                value={tkNotes}
                onChange={(e) => setTkNotes(e.target.value)}
                placeholder="Gift ideas, shipping buffer, or call reminder..."
                className="st-input"
              />
            </div>

            <div className="st-modal-footer">
              <button
                type="button"
                onClick={() => setShowTaskModal(false)}
                className="st-btn st-btn-ghost"
              >
                Cancel
              </button>
              <button type="submit" className="st-btn st-btn-primary">
                {editingTaskId ? 'Save Task' : 'Attach Task'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADD / EDIT EVENT MODAL */}
      {showEventModal && (
        <div
          className="st-backdrop"
          onClick={() => setShowEventModal(false)}
          role="presentation"
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label={editingEventId ? 'Edit Event' : 'Add People Event'}
            onSubmit={handleSaveEvent}
            onClick={(e) => e.stopPropagation()}
            className="st-modal"
          >
            <div className="st-modal-header">
              <h2 className="st-modal-title">
                {editingEventId ? 'Edit Event' : 'Add People Event'}
              </h2>
              <button
                type="button"
                aria-label="Close Event dialog"
                onClick={() => setShowEventModal(false)}
                className="st-icon-btn"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="st-form-row-3" style={{ gap: 8 }}>
              {(
                ['birthday', 'dinner', 'catchup', 'anniversary', 'milestone', 'other'] as PeopleEventKind[]
              ).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={evKind === k}
                  onClick={() => {
                    setEvKind(k);
                    if (k === 'birthday' || k === 'anniversary') {
                      setEvRecurring(true);
                      setEvTime('');
                    }
                  }}
                  className={`st-btn st-btn-xs ${
                    evKind === k ? 'st-btn-forest' : 'st-btn-ghost'
                  }`}
                >
                  {EVENT_KIND_LABELS[k]}
                </button>
              ))}
            </div>

            <div>
              <label htmlFor="ev-title" className="st-field-label">
                Event Title *
              </label>
              <input
                id="ev-title"
                type="text"
                required
                value={evTitle}
                onChange={(e) => setEvTitle(e.target.value)}
                placeholder="e.g. Coffee catch-up or Birthday"
                className="st-input"
              />
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="ev-date" className="st-field-label">
                  Date *
                </label>
                <input
                  id="ev-date"
                  type="date"
                  required
                  value={evDate}
                  onChange={(e) => setEvDate(e.target.value)}
                  className="st-input st-mono"
                />
              </div>
              <div>
                <label htmlFor="ev-time" className="st-field-label">
                  Time (optional)
                </label>
                <input
                  id="ev-time"
                  type="time"
                  value={evTime}
                  onChange={(e) => setEvTime(e.target.value)}
                  className="st-input st-mono"
                />
              </div>
            </div>

            <div className="st-form-row-2" style={{ alignItems: 'end' }}>
              <div>
                <label htmlFor="ev-person" className="st-field-label">
                  Link to Person (optional)
                </label>
                <select
                  id="ev-person"
                  value={evPersonId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setEvPersonId(pid);
                    if (pid && !evTitle.trim() && evKind === 'birthday') {
                      const p = peopleById[Number(pid)];
                      if (p) setEvTitle(`${p.name}'s Birthday`);
                    }
                  }}
                  className="st-select"
                >
                  <option value="">No linked person</option>
                  {people.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '9px 12px',
                  borderRadius: 11,
                  border: '1px solid var(--studio-line)',
                  background: 'var(--studio-paper-warm)',
                  fontSize: 13.5,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={evRecurring}
                  onChange={(e) => setEvRecurring(e.target.checked)}
                />
                <Repeat size={14} style={{ color: 'var(--studio-ink-secondary)' }} />
                <span>Repeats yearly</span>
              </label>
            </div>

            <div>
              <label htmlFor="ev-notes" className="st-field-label">
                Notes / Gift / Context
              </label>
              <textarea
                id="ev-notes"
                rows={2}
                value={evNotes}
                onChange={(e) => setEvNotes(e.target.value)}
                placeholder="Bring a gift, book recommendation, or reservation note..."
                className="st-textarea"
              />
            </div>

            <div className="st-modal-footer">
              <button
                type="button"
                onClick={() => setShowEventModal(false)}
                className="st-btn st-btn-ghost"
              >
                Cancel
              </button>
              <button type="submit" className="st-btn st-btn-forest">
                {editingEventId ? 'Save Changes' : 'Add to Calendar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADD / EDIT PERSON MODAL */}
      {showPersonModal && (
        <div
          className="st-backdrop"
          onClick={() => setShowPersonModal(false)}
          role="presentation"
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label={editingPersonId ? 'Edit Person' : 'Add Person'}
            onSubmit={handleSavePerson}
            onClick={(e) => e.stopPropagation()}
            className="st-modal"
          >
            <div className="st-modal-header">
              <h2 className="st-modal-title">
                <UserPlus size={18} aria-hidden="true" />
                <span>{editingPersonId ? 'Edit Person' : 'Add Person'}</span>
              </h2>
              <button
                type="button"
                aria-label="Close Person dialog"
                onClick={() => setShowPersonModal(false)}
                className="st-icon-btn"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="np-name" className="st-field-label">
                  Full Name *
                </label>
                <input
                  id="np-name"
                  type="text"
                  required
                  value={npName}
                  onChange={(e) => setNpName(e.target.value)}
                  className="st-input"
                />
              </div>
              <div>
                <label htmlFor="np-circle" className="st-field-label">
                  Circle
                </label>
                <select
                  id="np-circle"
                  value={npCircle}
                  onChange={(e) => setNpCircle(e.target.value as PersonCircle)}
                  className="st-select"
                >
                  <option value="inner">Inner Circle</option>
                  <option value="mentors">Mentors</option>
                  <option value="peers">Peers &amp; Builders</option>
                  <option value="family">Family &amp; Community</option>
                </select>
              </div>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="np-role" className="st-field-label">
                  Role / Relationship
                </label>
                <input
                  id="np-role"
                  type="text"
                  value={npRole}
                  onChange={(e) => setNpRole(e.target.value)}
                  placeholder="e.g. Robotics Engineer"
                  className="st-input"
                />
              </div>
              <div>
                <label htmlFor="np-company" className="st-field-label">
                  Organization / Context
                </label>
                <input
                  id="np-company"
                  type="text"
                  value={npCompany}
                  onChange={(e) => setNpCompany(e.target.value)}
                  className="st-input"
                />
              </div>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="np-location" className="st-field-label">
                  Location
                </label>
                <input
                  id="np-location"
                  type="text"
                  value={npLocation}
                  onChange={(e) => setNpLocation(e.target.value)}
                  className="st-input"
                />
              </div>
              <div>
                <label htmlFor="np-email" className="st-field-label">
                  Email
                </label>
                <input
                  id="np-email"
                  type="email"
                  value={npEmail}
                  onChange={(e) => setNpEmail(e.target.value)}
                  className="st-input"
                />
              </div>
            </div>

            <div className="st-form-row-3">
              <div>
                <label htmlFor="np-cadence" className="st-field-label">
                  Cadence (days)
                </label>
                <input
                  id="np-cadence"
                  type="number"
                  min={1}
                  max={3650}
                  value={npCadence}
                  onChange={(e) => setNpCadence(e.target.value)}
                  className="st-input st-mono"
                />
              </div>
              <div>
                <label htmlFor="np-last-contact" className="st-field-label">
                  Last Contacted
                </label>
                <input
                  id="np-last-contact"
                  type="date"
                  value={npLastContacted}
                  onChange={(e) => setNpLastContacted(e.target.value)}
                  className="st-input st-mono"
                />
              </div>
              <div>
                <label htmlFor="np-birthday" className="st-field-label">
                  Birthday (MM-DD)
                </label>
                <input
                  id="np-birthday"
                  type="text"
                  value={npBirthday}
                  onChange={(e) => setNpBirthday(e.target.value)}
                  placeholder="04-18"
                  className="st-input st-mono"
                />
              </div>
            </div>

            <div>
              <label htmlFor="np-met" className="st-field-label">
                How We Met
              </label>
              <input
                id="np-met"
                type="text"
                value={npHowWeMet}
                onChange={(e) => setNpHowWeMet(e.target.value)}
                className="st-input"
              />
            </div>

            <div>
              <label htmlFor="np-ask" className="st-field-label">
                Ask About Next
              </label>
              <textarea
                id="np-ask"
                rows={2}
                value={npAskNext}
                onChange={(e) => setNpAskNext(e.target.value)}
                className="st-textarea"
              />
            </div>

            <div className="st-modal-footer">
              <button
                type="button"
                onClick={() => setShowPersonModal(false)}
                className="st-btn st-btn-ghost"
              >
                Cancel
              </button>
              <button type="submit" className="st-btn st-btn-primary">
                {editingPersonId ? 'Save Changes' : 'Save Person'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* LOG TOUCHPOINT MODAL */}
      {showTouchpointModal && (
        <div
          className="st-backdrop"
          onClick={() => setShowTouchpointModal(false)}
          role="presentation"
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label="Log Catch-up"
            onSubmit={handleLogTouchpoint}
            onClick={(e) => e.stopPropagation()}
            className="st-modal"
            style={{ width: 'min(460px, 100%)' }}
          >
            <div className="st-modal-header">
              <h2 className="st-modal-title">
                <Heart size={16} style={{ color: 'var(--studio-sage)' }} aria-hidden="true" />
                <span>Log Catch-up</span>
              </h2>
              <button
                type="button"
                aria-label="Close Log Catch-up dialog"
                onClick={() => setShowTouchpointModal(false)}
                className="st-icon-btn"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="st-form-row-2">
              <div>
                <label htmlFor="tp-channel" className="st-field-label">
                  Channel
                </label>
                <select
                  id="tp-channel"
                  value={tpChannel}
                  onChange={(e) => setTpChannel(e.target.value as InteractionChannel)}
                  className="st-select"
                >
                  {Object.entries(CHANNEL_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="tp-date" className="st-field-label">
                  Date
                </label>
                <input
                  id="tp-date"
                  type="date"
                  value={tpDate}
                  onChange={(e) => setTpDate(e.target.value)}
                  className="st-input st-mono"
                />
              </div>
            </div>

            <div>
              <label htmlFor="tp-summary" className="st-field-label">
                What did you talk about? *
              </label>
              <textarea
                id="tp-summary"
                rows={3}
                required
                value={tpSummary}
                onChange={(e) => setTpSummary(e.target.value)}
                placeholder="Key updates, advice, shared recommendations..."
                className="st-textarea"
              />
            </div>

            <div>
              <label htmlFor="tp-followup" className="st-field-label">
                Ask About Next (updates dossier)
              </label>
              <input
                id="tp-followup"
                type="text"
                value={tpFollowUp}
                onChange={(e) => setTpFollowUp(e.target.value)}
                placeholder="Optional next follow-up prompt..."
                className="st-input"
              />
            </div>

            <div className="st-modal-footer">
              <button
                type="button"
                onClick={() => setShowTouchpointModal(false)}
                className="st-btn st-btn-ghost"
              >
                Cancel
              </button>
              <button type="submit" className="st-btn st-btn-primary">
                Save Catch-up
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
