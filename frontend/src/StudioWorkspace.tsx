import React from 'react';
import type { Citation } from './Synthesis';
import { ReadingIdeasTab } from './ReadingIdeasTab';
import { LabTab } from './LabTab';
import { PeopleTab } from './PeopleTab';
import { useStudioStore } from './studioApi';
import type { Tab } from './Workspace';
import type { ReadingJumpCommand, ReadingReturnTarget } from './bookReaderTypes';
import './studioTabs.css';

interface StudioWorkspaceProps {
  tab: Exclude<Tab, 'Life Admin'>;
  jumpTarget?: string | number;
  open: (tab: Tab, id?: number | string) => void;
  readingJumpCommand?: ReadingJumpCommand | null;
  onReturnToLearning?: (target: ReadingReturnTarget) => void;
  onOpenCourse?: (courseId: number) => void;
  onFocusModeChange?: (active: boolean) => void;
  onOpenCitation?: (source: Citation) => void;
}

export const StudioWorkspace: React.FC<StudioWorkspaceProps> = ({
  tab,
  jumpTarget,
  open,
  readingJumpCommand,
  onReturnToLearning,
  onOpenCourse,
  onFocusModeChange,
  onOpenCitation,
}) => {
  const {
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
  } = useStudioStore();

  const handlePromoteSparkToLab = async (highlightId: number) => {
    const res = await promoteHighlightToLab(highlightId);
    open('Lab', res.item.id);
  };

  const instantReaderJump = tab === 'Reading & Ideas' && readingJumpCommand?.mode === 'reader';

  if (loading && !instantReaderJump) {
    return (
      <main className="st-root">
        <p className="st-subtitle">Loading workspace…</p>
      </main>
    );
  }

  return (
    <main className="st-root">
      {error && (
        <div role="alert" className="st-alert" style={{ marginBottom: 16 }}>
          {error}
        </div>
      )}

      {tab === 'Reading & Ideas' && (
        <ReadingIdeasTab
          today={state.today}
          books={state.books}
          highlights={state.highlights}
          labItems={state.labItems}
          onCreateBook={createBook}
          onUpdateBook={updateBook}
          onDeleteBook={deleteBook}
          onUploadBookFile={uploadBookFile}
          onImportDigitalBook={importDigitalBook}
          onDeleteBookFile={deleteBookFile}
          onSyncBookFromReader={syncBookFromReader}
          onCreateHighlight={createHighlight}
          onRefreshHighlights={refresh}
          onMarkHighlightReviewed={markHighlightReviewed}
          onDeleteHighlight={deleteHighlight}
          onPromoteSparkToLab={handlePromoteSparkToLab}
          jumpTarget={jumpTarget}
          readingJumpCommand={readingJumpCommand}
          onReturnToLearning={onReturnToLearning}
          onFocusModeChange={onFocusModeChange}
        />
      )}

      {tab === 'Lab' && (
        <LabTab
          today={state.today}
          labItems={state.labItems}
          highlights={state.highlights}
          onCreateLabItem={createLabItem}
          onUpdateLabItem={updateLabItem}
          onDeleteLabItem={deleteLabItem}
          onRefresh={refresh}
          onOpenCourse={(courseId) => onOpenCourse?.(courseId)}
          onOpenLearning={(pathId) => onReturnToLearning?.({ page: 'learning', pathId, taskId: 0, label: 'Direction' })}
          onOpenSourceSpark={(hlId) => open('Reading & Ideas', `spark:${hlId}`)}
          focusedItemId={
            typeof jumpTarget === 'number'
              ? jumpTarget
              : typeof jumpTarget === 'string' && /^\d+$/.test(jumpTarget)
                ? Number(jumpTarget)
                : null
          }
        />
      )}

      {tab === 'People' && (
        <PeopleTab
          today={state.today}
          people={state.people}
          interactions={state.interactions}
          events={state.events}
          onCreatePerson={createPerson}
          onUpdatePerson={updatePerson}
          onDeletePerson={deletePerson}
          onLogInteraction={logInteraction}
          onCreateEvent={createEvent}
          onUpdateEvent={updateEvent}
          onDeleteEvent={deleteEvent}
          onNotify={showToast}
          jumpTarget={jumpTarget}
          onOpenCitation={onOpenCitation}
        />
      )}

      {toast && (
        <div role="status" className="st-toast">
          {toast}
        </div>
      )}
    </main>
  );
};
