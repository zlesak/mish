// Kontrola of the form: its findings, each with a link to its file, and what was recognised in the files.
import { isApiError } from '@mish/api-client';
import { useTranslation } from '@mish/i18n';
import { CheckPanel, type CheckItem } from '@mish/ui/check-panel';
import { useProblemText } from '../common/problem';
import { fileRowId, uploadFailureText } from './fileText';
import { isBackground, type FileEntry, type FormFinding } from './files';
import { findingText } from './findingText';
import type { PickedEntry } from './useUploads';

interface CheckItemsInput {
  t: ReturnType<typeof useTranslation<'models'>>['t'];
  problemText: (error: unknown) => string;
  errors: readonly FormFinding[];
  warnings: readonly FormFinding[];
  entries: readonly FileEntry[];
  picked: readonly PickedEntry[];
  /** The form's model has no orientation set. */
  noOrientation: boolean;
  /** A save was pressed and refused: what is missing is an error like any other. */
  refused: boolean;
  baseId: string;
  /** "Přejít na soubor". */
  goToFile: (key: string) => void;
}

function checkItems(input: CheckItemsInput): CheckItem[] {
  const { t, problemText, errors, warnings, entries, picked, noOrientation, refused, baseId, goToFile } = input;
  /** The first field or button of a panel of the form, by the id of its heading; of more selectors the first found. */
  const toPanel =
    (panel: string, ...what: string[]) =>
    () => {
      const section = document.getElementById(`${baseId}-${panel}`)?.closest('section');
      what
        .map((selector) => section?.querySelector<HTMLElement>(selector))
        .find(Boolean)
        ?.focus();
    };
  // The text of "Jiná" licence is there only once chosen; else the licence is the list itself.
  const originField = (field: unknown) =>
    field === 'licence'
      ? toPanel('basics', '[data-origin="other"] input', '[data-origin="licence"] button')
      : toPanel('basics', '[role="group"] input');
  const unfilled: Record<string, { word: string; onPress: () => void }> = {
    FORM_NAME_MISSING: { word: t('check.todo.name'), onPress: toPanel('basics', 'input') },
    FORM_MODEL_MISSING: { word: t('check.todo.file'), onPress: toPanel('files', 'button') },
  };

  function checkText(finding: FormFinding): string {
    const entry = finding.code === 'FILE_INTERRUPTED' ? entries.find((e) => e.key === finding.fileKey) : undefined;
    // The server answered: its reason, not "the upload broke off" (#737).
    return entry && isApiError(entry.problem)
      ? t('check.FILE_FAILED', { file: entry.file.name, reason: uploadFailureText(t, problemText, entry) })
      : findingText(t, finding);
  }

  function checkItem(finding: FormFinding, severity: 'error' | 'warning', index: number): CheckItem {
    const field = unfilled[finding.code];
    return {
      id: `${severity}-${index}-${finding.code}-${finding.fileKey ?? ''}`,
      todo: refused ? undefined : field?.word,
      // A file on its way is not something that broke.
      waiting: ['FILE_UPLOADING', 'FILE_CHECKING'].includes(finding.code) ? t('check.waiting') : undefined,
      severity,
      text: checkText(finding),
      ...(finding.fileKey && [...entries, ...picked].some((e) => e.key === finding.fileKey)
        ? {
            link: {
              label: t('check.goToFile'),
              href: `#${fileRowId(baseId, finding.fileKey)}`,
              onPress: () => goToFile(finding.fileKey!),
            },
          }
        : field
          ? { link: { label: t('check.goTo'), onPress: field.onPress } }
          : finding.code === 'ORIGIN_MISSING'
            ? { link: { label: t('check.goTo'), onPress: originField(finding.params?.['field']) } }
            : {}),
    };
  }

  const items: CheckItem[] = [
    ...errors.map((f, i) => checkItem(f, 'error', i)),
    ...warnings.map((f, i) => checkItem(f, 'warning', i)),
  ];
  const model = entries.find((e) => e.status === 'clean' && (e.check.type === 'obj' || e.check.type === 'glb'));
  if (model) {
    const count = entries.filter(
      (e) => e.status === 'clean' && (e.check.type === 'jpeg' || e.check.type === 'png') && !isBackground(e),
    ).length;
    const own = model.check.embeddedTextures ?? 0;
    items.push({
      id: 'recognised',
      severity: 'ok',
      keep: true,
      // A GLB may carry textures of its own; of a stored one the form does not know how many.
      text:
        model.stored && model.check.type === 'glb'
          ? t('check.recognisedStored', { count })
          : own > 0
            ? t('check.recognisedOwn', { own, count })
            : t('check.recognised', { type: model.check.type!.toUpperCase(), count }),
    });
    // #1001: without it the views of the model have no names. A mention: many models do not need one.
    if (noOrientation) items.push({ id: 'orientation', severity: 'info', text: t('check.noOrientation') });
  }
  return items;
}

/** What the check says of the form: for its panel and for the summary of a refused save. */
export function useCheckItems(props: Omit<CheckItemsInput, 't' | 'problemText'>) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  return checkItems({ ...props, t, problemText });
}

export function ModelCheck({ items }: { items: CheckItem[] }) {
  const { t } = useTranslation('models');
  const errors = items.some((i) => i.severity === 'error' && !i.waiting);
  return (
    <CheckPanel
      title={t('check.title')}
      items={items}
      summary={({ errors: e, warnings: w }) => t('form.checkSummary', { errors: e, warnings: w })}
      remaining={t('check.remaining')}
      listLabel={t('check.list')}
      severityLabels={{
        error: t('check.error'),
        warning: t('check.warning'),
        info: t('check.info'),
        ok: t('check.ok'),
      }}
      hint={errors ? t('check.hintErrors') : t('check.hintWarnings')}
    />
  );
}
