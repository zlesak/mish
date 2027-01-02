import { useMemo, useRef, useState, type ComponentType, type RefObject, useId } from 'react';
import { Link, useLocation } from 'react-router';
import { isApiError, isServerFault, type LostSave, type OpenCreate } from '@mish/api-client';
import type { QuizInput, QuizWithAnswers } from '@mish/api-client/quizzes';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { CheckPanel, type CheckItem } from '@mish/ui/check-panel';
import { LeaveGuardDialog } from '@mish/ui/leave-guard';
import { LocalDraftOffer } from '@mish/ui/local-draft';
import { LazyDialog, Notification } from '@mish/ui/notification';
import { useNarrowOutline } from '@mish/ui/outline-panel';
import { SidePanelEdge } from '@mish/remote-kit/side-panel';
import { revealNotice, SaveBar } from '@mish/ui/save-bar';
import { StatusBadge } from '@mish/ui/status-badge';
import { useProblemText } from '../common/problem';
import { hrefs } from '../routes';
import { BasicsPanel } from './BasicsPanel';
import { BlockedNotice } from './BlockedNotice';
import { blocking, hintsWithAnswer, questionOf, type EditorFinding } from './check';
import { totalPoints, type Draft } from './draft';
import { findingText, todoWord } from './findingText';
import { HandedInNotice } from './HandedInNotice';
import { ModelDialog } from './ModelDialog';
import { Outline, type Mark } from './Outline';
import { QuestionsPanel } from './QuestionsPanel';
import type { ReloadResult } from './saveState';
import { useEditorFocus } from './useEditorFocus';
import { useQuizCheck } from './useQuizCheck';
import { useQuizDraft } from './useQuizDraft';
import { useQuizSave } from './useQuizSave';
import { placeGone } from './useSubchapters';
import { readWhole, storeWhole } from './viewPreference';
import styles from './Editor.module.css';

export type { ReloadResult };

/** Of two marks of one row the worse one stands. */
const WORSE: Record<Mark, number> = { todo: 0, warn: 1, fault: 2 };

export interface QuizEditorProps {
  Page: ComponentType<RemotePageProps>;
  /** The quiz to edit (with its key, as `getQuizWithAnswers` returns it); absent on /quizzes/new. */
  quiz?: QuizWithAnswers;
  /** Where the quiz list and the quiz pages are mounted. */
  basePath: string;
  /** A new quiz was saved and the editor stays: the page then keeps it under the quiz's edit address. */
  onCreated: (id: string) => void;
  /**
   * Reads the quiz again (after "Kvíz se mezitím změnil"); the page then starts from the new version. Resolves whether
   * the read succeeded, and why not: after a failure the editor stays as it is and says so (#438).
   */
  reload: () => Promise<ReloadResult>;
  /** Started from the version that `reload` read: "Načtena aktuální verze" says so and takes the focus (#432). */
  reloaded?: boolean;
}

/** Opens the list of the check and takes the keyboard to its button. */
function showWholeList(panelId: string) {
  const toggle = document.getElementById(panelId)?.querySelector<HTMLButtonElement>('[data-stop="toggle"] button');
  if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
  toggle?.focus();
  toggle?.scrollIntoView?.({ block: 'start' });
}

/**
 * The quiz editor (#90, board KvizEditor): basics, the six question types, Kontrola from quiz-core, saving as a draft or
 * publishing, version conflicts (QZ-033) and leaving with unsaved changes. The rules are quiz-core's (`check.ts`); the
 * server stays the authority and its findings land at the same fields (`serverFindings`). The key is the author's:
 * this page is reachable only by the owner or an admin and the key goes nowhere else.
 */
export function QuizEditor(props: QuizEditorProps) {
  // "Obnovit" starts the form again from the stored draft (R57).
  const [restored, setRestored] = useState<{ body: Draft; n: number } | null>(null);
  // What the server holds after a save that left the editor open (with later changes unsaved).
  const [saved, setSaved] = useState<QuizWithAnswers>();
  // All outlive "Obnovit": the version saved for a publish whose result is unknown, a save and a create without an
  // answer.
  const createRef = useRef<OpenCreate<QuizInput>>(undefined);
  const unknownRef = useRef<number>(undefined);
  const lostRef = useRef<LostSave<QuizWithAnswers>>(undefined);
  const quiz = saved ?? props.quiz;
  return (
    <QuizEditorForm
      key={restored?.n ?? 0}
      {...props}
      {...(quiz ? { quiz } : null)}
      stayed={saved !== undefined}
      onStay={setSaved}
      unknownRef={unknownRef}
      lostRef={lostRef}
      createRef={createRef}
      // A form restored from the local draft holds the author's edits, not just the version that was loaded.
      reloaded={props.reloaded === true && !restored}
      restored={restored?.body}
      onRestore={(body) => setRestored({ body, n: (restored?.n ?? 0) + 1 })}
    />
  );
}

interface FormProps extends QuizEditorProps {
  restored: Draft | undefined;
  onRestore: (body: Draft) => void;
  stayed: boolean;
  onStay: (saved: QuizWithAnswers) => void;
  unknownRef: RefObject<number | undefined>;
  lostRef: RefObject<LostSave<QuizWithAnswers> | undefined>;
  createRef: RefObject<OpenCreate<QuizInput> | undefined>;
}

function QuizEditorForm(props: FormProps) {
  const { Page, quiz, basePath, reloaded, restored } = props;
  const { t } = useTranslation('quiz-editor');
  const format = useFormat();
  const problemText = useProblemText('quiz-editor');
  const editing = quiz !== undefined;
  const published = quiz?.state === 'published';
  const whoId = useId();
  const checkId = useId();
  const arriveAt = (useLocation().state as { field?: string } | null)?.field;

  const form = useQuizDraft({ quiz, restored });
  const { draft, refused } = form;
  const [picking, setPicking] = useState<string | null>(null);
  const [whole, setWhole] = useState(readWhole);
  const narrow = useNarrowOutline();
  const [outlineOpen, setOutlineOpen] = useState(false);
  // A panel left open in a narrow window is not to come back by itself after a wide one.
  if (!narrow && outlineOpen) setOutlineOpen(false);
  const data = useQuizCheck(quiz, draft);
  const { check } = data;
  // The list of areas takes the keyboard only once its model has come; until then it is disabled.
  const arriveWaits =
    arriveAt?.endsWith('/key/areaId') && [...data.models.values()].some((m) => m.status === 'loading');
  const save = useQuizSave(props, form, data);
  const { busy, dirty, sending, guard, takesLong, localDraft, requestSave, error: saveError } = save;
  const { blocked, conflict, reload, status } = save.state;
  const { failure: reloadFailed, pending: reloading } = reload;
  const publishFailed = status.is === 'publishFailed';
  // What the dialog of a conflict is about.
  const publish = conflict?.about === 'publish' ? conflict : undefined;
  const write = conflict?.about === 'write' ? conflict : undefined;
  const savedByValues = { who: 'other', name: '', ...conflict?.by };
  const { rootRef, blockedRef, publishFailedRef, reloadedRef, restoredRef, reloadFailedRef, ...focus } = useEditorFocus(
    {
      form,
      save,
      arriveAt: arriveWaits ? undefined : arriveAt,
      reloaded: reloaded === true,
      restored: restored !== undefined,
      whole,
      narrow,
    },
  );

  // ---- what the form shows ----
  const findings = useMemo<EditorFinding[]>(() => [...refused, ...check.findings], [refused, check.findings]);
  // What the outline marks at each question, and under -1 at the name and the settings.
  const marks = new Map<number, Mark>();
  for (const f of findings) {
    // About the list of questions as a whole: no row of its own.
    if (f.pointer === '/questions') continue;
    const row = questionOf(f.pointer) ?? -1;
    const mark: Mark =
      !blocked && todoWord(t, f) !== undefined
        ? 'todo'
        : f.blocks === 'save' || published || blocked === 'publish'
          ? 'fault'
          : 'warn';
    if (WORSE[mark] >= WORSE[marks.get(row) ?? 'todo']) marks.set(row, mark);
  }
  const faulty = new Set([...marks].flatMap(([row, mark]) => (mark === 'fault' ? [row] : [])));
  const shown = useMemo(() => (blocked ? findings : []), [blocked, findings]);
  const messages = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of shown) if (!map.has(f.pointer)) map.set(f.pointer, findingText(t, f));
    return map;
  }, [shown, t]);
  const sentence = (f: EditorFinding) =>
    f.blocks === 'publish' && !published ? t('check.publishOnly', { text: findingText(t, f) }) : findingText(t, f);

  const picked = draft.questions.find((q) => q.uid === picking);
  const pickedModelId = picked?.type === 'TEXTURE_CLICK' && picked.modelId ? picked.modelId : null;
  const blockedFindings = blocked ? blocking(findings, blocked, published) : [];
  const saveUnknown = isApiError(saveError) && saveError.code === 'SAVE_UNKNOWN';
  /** The title says no more than the text: a create without a known result may have been stored too. */
  const resultUnknown = saveUnknown || (isApiError(saveError) && saveError.code === 'CREATE_UNKNOWN');
  // A refusal with findings is said by the "blocked" notice; any other failure by its own, also next to it (#638).
  const refusal = isApiError(saveError) && saveError.status === 422 && Boolean(saveError.errors?.length);
  const errorText = (error: unknown) => {
    const code = isApiError(error) ? error.code : '';
    return code === 'CREATE_UNKNOWN'
      ? t('createUnknown.text')
      : code === 'CREATE_STALE'
        ? t('createStale.text')
        : saveUnknown
          ? isServerFault(saveError)
            ? t('common:saveServerFault')
            : t('saveUnknown.text')
          : code === 'NOT_SAVED'
            ? t('notSaved.text')
            : problemText(error);
  };
  const total = draft.questions.length;
  const counts = t('bar.summary', { questions: total, points: totalPoints(draft) });

  const items: CheckItem[] = findings.map((f, index) => ({
    todo: blocked ? undefined : todoWord(t, f),
    id: `${f.blocks}-${f.code}-${f.pointer}-${findings.slice(0, index).filter((o) => o.code === f.code && o.pointer === f.pointer).length}`,
    kind: t('check.kind', { code: f.code }),
    // Only not filled in yet stands in the line of what is left (CH-059), though it stops publishing only (QZ-070).
    severity: f.blocks === 'save' || published || (!blocked && todoWord(t, f) !== undefined) ? 'error' : 'warning',
    text: sentence(f),
    link: { label: t('check.goTo'), onPress: () => focus.showFinding(f.pointer) },
  }));
  // Seen without opening the list, counted nowhere: it stops neither saving nor publishing.
  for (const i of hintsWithAnswer(draft))
    items.push({
      id: `hint-answer-${draft.questions[i]!.uid}`,
      severity: 'info',
      keep: true,
      text: t('check.hintHasAnswer', { n: i + 1 }),
      link: { label: t('check.goTo'), onPress: () => focus.showFinding(`/questions/${i}/placeholder`) },
    });
  // QZ-094: a note as well; the students then get no link to the subchapter.
  draft.questions.forEach((q, i) => {
    if (placeGone(data.places, q.subchapterId))
      items.push({
        id: `place-gone-${q.uid}`,
        // Not 'warning': the summary counts those among what stops publishing.
        severity: 'info',
        keep: true,
        text: t('check.placeGone', { n: i + 1 }),
        link: { label: t('check.goTo'), onPress: () => focus.showFinding(`/questions/${i}/subchapterId`) },
      });
  });
  if (!check.modelsReady)
    items.push({
      id: 'models-checking',
      // Nothing was passed: neutral, also for a reader.
      severity: 'info',
      text: check.modelsUnknown ? t('check.modelsUnknown') : t('check.checkingModels'),
      keep: true,
    });

  const title = editing ? t('edit.title') : t('create.title');
  const publishLabel = published ? t('bar.savePublished') : t('bar.publish');
  // Who will see the quiz: of a draft once published, of a published one once its changed chapter is saved.
  const who = !published
    ? draft.chapterId
      ? t('bar.whoSees.chapter')
      : t('bar.whoSees.everybody')
    : (draft.chapterId ?? null) === (quiz?.chapterId ?? null)
      ? null
      : draft.chapterId
        ? t('bar.whoSeesSaved.chapter')
        : t('bar.whoSeesSaved.everybody');
  // What the main button asks for: a published quiz is only saved.
  const mainIntent = published ? 'save' : 'publish';
  const cancel = () => guard.go(quiz?.id ? hrefs.detail(basePath, quiz.id) : hrefs.list(basePath));
  // After a save that left the editor open, "Zrušit" would sound like taking it back.
  const cancelLabel = props.stayed && !dirty ? t('bar.show') : t('bar.cancel');
  const cancelAction = {
    id: 'cancel',
    label: cancelLabel,
    onAction: cancel,
    control: (
      <Button variant="quiet" onPress={cancel}>
        {cancelLabel}
      </Button>
    ),
  };

  return (
    <Page title={title}>
      <div className={styles.editor} ref={rootRef}>
        {quiz?.id ? <HandedInNotice quizId={quiz.id} /> : null}
        {/* One notice about where the form's content comes from, the newest event's: a failed read of the current
            version, the restored local draft, or the loaded current version. */}
        {reloadFailed ? (
          <div ref={reloadFailedRef} tabIndex={-1}>
            {/* Focused instead of announced, like the notices below: read once. A refused read cannot be retried: the
                way out is the one of the page's own load error, the quiz list (the edits stay in the form until then). */}
            <Notification
              tone="danger"
              live="off"
              title={reloadFailed.reason === 'forbidden' ? t('load.notOwner.title') : t('reloadFailed.title')}
              action={
                reloadFailed.reason !== 'other' ? (
                  <Link to={hrefs.list(basePath)}>{t('load.list')}</Link>
                ) : (
                  <Button
                    variant="secondary"
                    isPending={reloading}
                    pendingLabel={t('load.loading')}
                    onPress={() => void save.loadCurrent()}
                  >
                    {t('common.retry')}
                  </Button>
                )
              }
            >
              {reloadFailed.reason === 'gone'
                ? `${t('reloadFailed.gone')} `
                : reloadFailed.reason === 'forbidden'
                  ? `${t('load.notOwner.text')} `
                  : null}
              {t('reloadFailed.text')}
            </Notification>
          </div>
        ) : restored && !publishFailed ? (
          <div ref={restoredRef} tabIndex={-1}>
            <Notification tone="info" live="off" title={t('restored.title')}>
              {t('restored.text')}
            </Notification>
          </div>
        ) : reloaded && !publishFailed ? (
          <div ref={reloadedRef} tabIndex={-1}>
            {/* Focused instead of announced, like the notice of a failed publish: read once. It comes before the
                offer of the local draft, so reading on from it reaches the unsaved edits the reload set aside. */}
            <Notification tone="info" live="off" title={t('reloaded.title')}>
              {t('reloaded.text')}
            </Notification>
          </div>
        ) : null}

        {localDraft.offer ? (
          <LocalDraftOffer
            // The next offer is a new notice: a second press meant for this one does not answer it.
            key={localDraft.offer.savedAt}
            title={t('localDraft.title', { when: format.dateTime(new Date(localDraft.offer.savedAt)) })}
            warning={
              localDraft.offer.failed
                ? localDraft.offer.full
                  ? t('localDraft.full')
                  : t('localDraft.failed')
                : localDraft.offer.outdated
                  ? t('localDraft.outdated')
                  : undefined
            }
            restoreLabel={t('localDraft.restore')}
            discardLabel={t('localDraft.discard')}
            onRestore={localDraft.restore}
            onDiscard={() => {
              localDraft.discard();
              // #443: the offer goes with its button; the keyboard goes to the form's first field, not to <body>.
              focus.toName();
            }}
          />
        ) : null}

        {publishFailed ? (
          <div ref={publishFailedRef} tabIndex={-1}>
            {/* Focused instead of announced (#385): as an alert it would be read a second time. */}
            <Notification tone="warning" live="off" title={t('publishFailed.title')}>
              {t('publishFailed.text')}
            </Notification>
          </div>
        ) : null}

        {saveError && !(blocked && refusal) ? (
          <div ref={revealNotice}>
            <Notification tone="danger" title={resultUnknown ? t('left.saveUnknown') : t('saveFailed')}>
              {errorText(saveError)}
            </Notification>
          </div>
        ) : null}

        <div className={styles.layout}>
          <div className={styles.side}>
            <Outline
              draft={draft}
              current={form.current}
              undo={form.undo}
              marks={marks}
              models={data.models}
              actions={focus}
              counts={counts}
              points={totalPoints(draft)}
              whole={whole}
              onWholeChange={(next) => {
                setWhole(next);
                storeWhole(next);
                // The chosen question stays in sight among all of them.
                focus.open(form.current, true);
              }}
              narrow={narrow}
              isOpen={outlineOpen}
              onOpenChange={setOutlineOpen}
            />
          </div>
          {narrow ? null : (
            <SidePanelEdge
              folded={false}
              labels={{
                width: t('common:sidePanel.width'),
                value: (percent) => t('common:sidePanel.value', { percent }),
                // Nothing folds the outline: there is no handle.
                fold: '',
                unfold: '',
              }}
            />
          )}
          <div className={styles.sections}>
            {whole || form.current === null ? (
              <div onFocus={() => form.show(null)}>
                <BasicsPanel
                  draft={draft}
                  onChange={form.changeBasics}
                  messages={messages}
                  chapter={data.chapter}
                  onChapter={(chapter) => {
                    data.noteChapter(chapter);
                    form.changeBasics({ chapterId: chapter?.id ?? null });
                  }}
                  chaptersFailed={data.chaptersFailed}
                  joinedChapter={
                    quiz?.chapterId ? { id: quiz.chapterId, name: quiz.chapterName ?? quiz.chapterId } : undefined
                  }
                  stored={quiz?.id ? { passPercent: form.initial.passPercent } : undefined}
                />
              </div>
            ) : (
              <p className={styles.quizName}>{draft.name}</p>
            )}

            <QuestionsPanel
              form={form}
              actions={focus}
              whole={whole}
              narrow={narrow}
              outlineOpen={outlineOpen}
              faulty={faulty}
              shown={shown}
              messages={messages}
              models={data.models}
              places={data.places}
              onChooseModel={setPicking}
            />
          </div>
        </div>
        <SaveBar
          label={t('bar.label')}
          status={
            <>
              {editing ? (
                <StatusBadge
                  tone={published ? 'success' : 'neutral'}
                  label={published ? t('bar.state.published') : t('bar.state.draft')}
                />
              ) : null}
              <span className={styles.barState}>{editing ? t('bar.editing') : t('bar.new')}</span>
              {dirty ? <span className={styles.muted}>{`· ${t('bar.dirty')}`}</span> : null}
            </>
          }
          notices={
            // The slow save is said here: in sight from wherever "Uložit" was pressed (#764).
            takesLong || (blocked && (blockedFindings.length > 0 || refusal)) ? (
              <>
                {takesLong ? (
                  <Notification tone="warning" title={t('common:save.slow.title')}>
                    <p>{t('common:save.slow.text')}</p>
                  </Notification>
                ) : null}
                {blocked && (blockedFindings.length > 0 || refusal) ? (
                  <BlockedNotice
                    noticeRef={blockedRef}
                    intent={blocked}
                    findings={blockedFindings}
                    otherwise={blockedFindings.length > 0 ? '' : errorText(saveError)}
                    onShow={focus.showFinding}
                    onShowAll={() => showWholeList(checkId)}
                  />
                ) : null}
              </>
            ) : null
          }
          hint={
            who ? (
              <p id={whoId} className={styles.hint}>
                {who}
                {published || draft.chapterId ? null : (
                  <>
                    {' '}
                    <button
                      type="button"
                      className={styles.hintAction}
                      // WebKit does not focus a clicked button; the field takes the focus right after.
                      onClick={() => focus.showFinding('/chapterId')}
                    >
                      {t('bar.whoSees.join')}
                    </button>
                  </>
                )}
              </p>
            ) : null
          }
          check={
            <CheckPanel
              flat
              id={checkId}
              title={t('check.title')}
              items={items}
              summary={(counts) => t('check.summary', counts)}
              remaining={t('check.remaining')}
              listLabel={t('check.list')}
              severityLabels={{
                error: t('check.severity.error'),
                warning: t('check.severity.warning'),
                ok: t('check.severity.ok'),
                info: t('check.severity.info'),
              }}
              hint={t('check.hint')}
            />
          }
          // With two buttons only there is room for both; a draft has three.
          more={[{ ...cancelAction, inMenu: !published }]}
        >
          {published ? null : (
            <Button
              variant="secondary"
              data-save-button="draft"
              isPending={busy === 'save'}
              pendingLabel={t('bar.saving')}
              isDisabled={busy !== null && busy !== 'save'}
              onPress={() => void requestSave('save')}
            >
              {t('bar.saveDraft')}
            </Button>
          )}
          <Button
            data-save-button="main"
            isPending={busy === mainIntent}
            pendingLabel={t('bar.saving')}
            isDisabled={busy !== null && busy !== mainIntent}
            onPress={() => void requestSave(mainIntent)}
            {...(who ? { 'aria-describedby': whoId } : null)}
          >
            {publishLabel}
          </Button>
        </SaveBar>
      </div>

      <div className={styles.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">
        {focus.announcement}
      </div>

      <ModelDialog
        isOpen={picking !== null}
        {...(pickedModelId ? { selectedId: pickedModelId } : {})}
        onClose={() => setPicking(null)}
        onSelect={(model) => {
          const uid = picking;
          setPicking(null);
          if (!uid) return;
          const held = form.draft.questions.find((q) => q.uid === uid);
          if (held?.type === 'TEXTURE_CLICK' && held.areaId && held.modelId !== model.id)
            focus.announce(t('texture.areaCleared'));
          form.chooseModel(uid, model);
        }}
      />

      <LazyDialog
        isOpen={conflict !== null}
        // "Zůstat v editoru", the close button or Escape: back to the button whose save met the conflict.
        onOpenChange={(isOpen) => !isOpen && save.closeConflict()}
        role="alertdialog"
        title={publish?.unknown ? t('publishUnknown.title') : t('conflict.title')}
        closeLabel={t('conflict.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('conflict.back')}
            </Button>
            <Button
              onPress={() => {
                save.closeConflict();
                void save.loadCurrent();
              }}
            >
              {t('conflict.reload')}
            </Button>
          </>
        )}
      >
        {publish ? (
          <p>{publish.unknown ? t('publishUnknown.text') : t('publishConflict.text', savedByValues)}</p>
        ) : (
          <>
            <p>{write?.moved ? t('conflict.movedText') : t('conflict.text', savedByValues)}</p>
            {write?.kept || dirty ? <p>{write?.kept ? t('conflict.reloadNote') : t('conflict.lostNote')}</p> : null}
          </>
        )}
      </LazyDialog>

      <LeaveGuardDialog
        isOpen={guard.pending !== null}
        title={t('leave.title')}
        text={published ? t('leave.textPublished') : t('leave.text')}
        closeLabel={t('leave.close')}
        stayLabel={t('leave.stay')}
        leaveLabel={t('leave.leave')}
        saveLabel={published ? t('leave.savePublished') : t('leave.saveDraft')}
        onStay={guard.stay}
        {...(sending
          ? {
              title: t('common:save.leave.title'),
              text: t('common:save.leave.text'),
              leaveLabel: t('common:save.leave.leave'),
              saveLabel: undefined,
            }
          : {})}
        // An explicit "Odejít bez uložení" is a deliberate discard: the local record goes too (a closed tab keeps it).
        onLeave={() => {
          // #715: left during a save, the text is not discarded: the save may still fail.
          if (!sending) localDraft.clear();
          guard.leave();
        }}
        onSave={() => void guard.saveThenLeave(() => requestSave('save'))}
      />
    </Page>
  );
}
