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
  baseId: string;
  /** "Přejít na soubor". */
  goToFile: (key: string) => void;
}

function checkItems(input: CheckItemsInput): CheckItem[] {
  const { t, problemText, errors, warnings, entries, picked, noOrientation, baseId, goToFile } = input;

  function checkText(finding: FormFinding): string {
    const entry = finding.code === 'FILE_INTERRUPTED' ? entries.find((e) => e.key === finding.fileKey) : undefined;
    // The server answered: its reason, not "the upload broke off" (#737).
    return entry && isApiError(entry.problem)
      ? t('check.FILE_FAILED', { file: entry.file.name, reason: uploadFailureText(t, problemText, entry) })
      : findingText(t, finding);
  }

  function checkItem(finding: FormFinding, severity: 'error' | 'warning', index: number): CheckItem {
    return {
      id: `${severity}-${index}-${finding.code}-${finding.fileKey ?? ''}`,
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

export function ModelCheck(props: Omit<CheckItemsInput, 't' | 'problemText'>) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  return (
    <CheckPanel
      title={t('check.title')}
      subtitle={t('check.subtitle')}
      items={checkItems({ ...props, t, problemText })}
      summary={({ errors: e, warnings: w }) => t('form.checkSummary', { errors: e, warnings: w })}
      severityLabels={{
        error: t('check.error'),
        warning: t('check.warning'),
        info: t('check.info'),
        ok: t('check.ok'),
      }}
      hint={props.errors.length > 0 ? t('check.hintErrors') : t('check.hintWarnings')}
    />
  );
}
