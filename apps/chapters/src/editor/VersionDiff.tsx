import { memo, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import type { ChapterContent, WorkCredit } from '@mish/content';
import {
  blockDetail,
  type BlockDetail,
  type BlockEntry,
  type ChapterDiff,
  type Piece,
  type SubchapterEntry,
  type TextDiff,
} from '@mish/content/compare';
import { ContentView } from '@mish/content/react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { ChapterImageById, renderChapterImage, renderImageCredit } from '../common/ChapterImageById';
import styles from './Editor.module.css';
import type { ComparedState } from './VersionCompare';

export interface VersionNames {
  model: (id: string) => string;
  area: (modelId: string, textureId: string, areaId: string) => string;
}

/** CH-082: above this many changes only the first subchapters are opened. */
const MANY_CHANGES = 100;
const OPENED_OF_MANY = 3;
/** One slice of work on a large chapter: then the page answers the reader before the next. */
const SLICE_MS = 40;
const SLICE_BLOCKS = 25;

type Kind = 'added' | 'removed' | 'changed' | 'moved';
const SIGNS: Readonly<Record<Kind, string>> = { added: '+', removed: '−', changed: '±', moved: '↕' };
/** What of a block is compared word by word. */
const COMPARED_PARTS: readonly string[] = ['text', 'caption', 'items', 'content', 'code', 'alt'];
const KINDS = ['paragraph', 'header', 'quote', 'list', 'table', 'code', 'image'] as const;

/** The words that go by what happened to a block or a row, and by the block's type. */
function useDiffWords() {
  const { t } = useTranslation('chapters');
  const status: Readonly<Record<Kind, string>> = {
    added: t('editor.history.status.added'),
    removed: t('editor.history.status.removed'),
    changed: t('editor.history.status.changed'),
    moved: t('editor.history.status.moved'),
  };
  const row: Readonly<Record<'added' | 'removed' | 'changed', string>> = {
    added: t('editor.history.row.added'),
    removed: t('editor.history.row.removed'),
    changed: t('editor.history.row.changed'),
  };
  const kind: Readonly<Record<(typeof KINDS)[number] | 'other', string>> = {
    paragraph: t('editor.history.kind.paragraph'),
    header: t('editor.history.kind.header'),
    quote: t('editor.history.kind.quote'),
    list: t('editor.history.kind.list'),
    table: t('editor.history.kind.table'),
    code: t('editor.history.kind.code'),
    image: t('editor.history.kind.image'),
    other: t('editor.history.kind.other'),
  };
  /** Said to a screen reader before what was added or removed. */
  const said: Readonly<Record<'added' | 'removed', string>> = {
    added: t('editor.history.sr.added'),
    removed: t('editor.history.sr.removed'),
  };
  return { status, row, kind, said };
}

interface StoredBlock {
  id?: string;
  type?: string;
  data?: Record<string, unknown>;
}
const blockOf = (value: unknown) => (value ?? {}) as StoredBlock;

/** How many of `length` things are on the page: a slice at a time, so a long list never holds the page. */
function useSlices(length: number): number {
  const [count, setCount] = useState(SLICE_BLOCKS);
  useEffect(() => {
    if (count >= length) return undefined;
    const timer = setTimeout(() => setCount(count + SLICE_BLOCKS));
    return () => clearTimeout(timer);
  }, [count, length]);
  return Math.min(count, length);
}

const NONE: readonly BlockDetail[] = [];

/** The words of the changed blocks, counted a slice at a time, and only for what is open. */
function useDetails(entries: readonly BlockEntry[]): readonly BlockDetail[] {
  const [done, setDone] = useState({ entries, list: NONE });
  const list = done.entries === entries ? done.list : NONE;
  useEffect(() => {
    if (list.length >= entries.length) return undefined;
    const timer = setTimeout(() => {
      const next = [...list];
      const until = performance.now() + SLICE_MS;
      do next.push(blockDetail(entries[next.length]!));
      while (next.length < entries.length && next.length - list.length < SLICE_BLOCKS && performance.now() < until);
      setDone({ entries, list: next });
    });
    return () => clearTimeout(timer);
  }, [entries, list]);
  return list;
}

/** One slice of blocks, drawn once: the slices after it must not draw it again. */
const Slice = memo(
  function Slice({ blocks }: { blocks: readonly unknown[] }) {
    return (
      <ContentView
        content={{ blocks } as ChapterContent}
        renderImage={renderChapterImage}
        renderImageCredit={renderImageCredit}
        topHeadingLevel={3}
      />
    );
  },
  (a, b) => a.blocks.length === b.blocks.length && a.blocks.every((block, i) => block === b.blocks[i]),
);

/** Stored blocks as the reader shows them. */
function Blocks({ blocks }: { blocks: readonly unknown[] }) {
  const count = useSlices(blocks.length);
  const slices: unknown[][] = [];
  for (let at = 0; at < count; at += SLICE_BLOCKS) slices.push(blocks.slice(at, at + SLICE_BLOCKS));
  return slices.map((slice, i) => <Slice key={i} blocks={slice} />);
}

/** One change, named for who does not see the colour and the sign. */
function ChangeBox({
  kind,
  title,
  detail,
  children,
}: {
  kind: Kind;
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className={styles.change} data-kind={kind}>
      <p className={styles.changeHead}>
        <span aria-hidden="true">{SIGNS[kind]} </span>
        <strong id={id}>{title}</strong>
        {detail ? <span className={styles.muted}> {detail}</span> : null}
      </p>
      {children}
    </div>
  );
}

/** What was removed or added: struck through or underlined, and said to a screen reader. */
function Mark({ kind, children }: { kind: 'added' | 'removed'; children: ReactNode }) {
  const { t } = useTranslation('chapters');
  const { said } = useDiffWords();
  const Tag = kind === 'added' ? 'ins' : 'del';
  return (
    <Tag>
      <span className={styles.visuallyHidden}>{said[kind]} </span>
      {children}
      <span className={styles.visuallyHidden}> {t('editor.history.sr.end')} </span>
    </Tag>
  );
}

const WRAPPERS = { b: 'strong', i: 'em', u: 'u', s: 's', code: 'code' } as const;

/** Words with their format; a link is shown as one but leads nowhere. */
function pieces(list: readonly Piece[]): ReactNode {
  return list.map((piece, i) => {
    let word: ReactNode = piece.text;
    for (const format of piece.format) {
      const Tag = WRAPPERS[format];
      word = <Tag>{word}</Tag>;
    }
    if (piece.link !== null) word = <span className={styles.linkWords}>{word}</span>;
    return (
      <span key={i}>
        {i > 0 ? piece.space : ''}
        {word}
      </span>
    );
  });
}

/** One text compared by words. */
function Words({ text }: { text: TextDiff }) {
  const { t } = useTranslation('chapters');
  // Almost all new: mixed words could not be read, so the old text as a whole, then the new one.
  const segments = text.rewritten
    ? [
        { kind: 'removed' as const, older: text.segments.flatMap((s) => s.older), newer: [] },
        { kind: 'added' as const, older: [], newer: text.segments.flatMap((s) => s.newer) },
      ]
    : text.segments;
  return segments.map((segment, i) => {
    const words = segment.kind === 'removed' ? segment.older : segment.newer;
    const space = words[0]?.space ?? '';
    if (words.length === 0) return null;
    if (segment.kind === 'added' || segment.kind === 'removed')
      return (
        <span key={i}>
          {space || (i > 0 && text.rewritten ? ' ' : '')}
          <Mark kind={segment.kind}>{pieces(words)}</Mark>
        </span>
      );
    return (
      <span key={i}>
        {space}
        {pieces(words)}
        {segment.kind === 'same' ? null : (
          <span className={styles.chip}>
            {segment.kind === 'format' ? t('editor.history.formatChanged') : t('editor.history.linkChanged')}
          </span>
        )}
      </span>
    );
  });
}

const differs = (text: TextDiff) => text.segments.some((s) => s.kind !== 'same');
const isEmpty = (text: TextDiff) => text.segments.every((s) => s.older.length + s.newer.length === 0);

function Labelled({ label, text }: { label: string; text: TextDiff }) {
  if (isEmpty(text)) return null;
  return (
    <p className={styles.muted}>
      {label}: <Words text={text} />
    </p>
  );
}

function OldThenNew({ older, newer }: { older: unknown; newer: unknown }) {
  const { t } = useTranslation('chapters');
  return (
    <>
      <div className={styles.whole} data-kind="removed">
        <p className={styles.changeHead}>− {t('editor.history.before')}</p>
        <Blocks blocks={[older]} />
      </div>
      <div className={styles.whole} data-kind="added">
        <p className={styles.changeHead}>+ {t('editor.history.after')}</p>
        <Blocks blocks={[newer]} />
      </div>
    </>
  );
}

function Picture({ block, label }: { block: unknown; label: string }) {
  const data = blockOf(block).data ?? {};
  const file = (data['file'] ?? {}) as Record<string, unknown>;
  const alt = typeof data['alt'] === 'string' ? data['alt'] : '';
  return (
    <figure className={styles.figure}>
      <figcaption className={styles.muted}>{label}</figcaption>
      {typeof file['imageId'] === 'string' ? (
        <ChapterImageById
          imageId={file['imageId']}
          alt={alt}
          className={styles.comparedImage!}
          {...(typeof file['width'] === 'number' ? { width: file['width'] } : {})}
          {...(typeof file['height'] === 'number' ? { height: file['height'] } : {})}
        />
      ) : (
        <Blocks blocks={[block]} />
      )}
      {data['credit'] ? renderImageCredit(data['credit'] as WorkCredit) : null}
    </figure>
  );
}

/** A changed block, in one text. */
function Changed({ entry, detail }: { entry: BlockEntry; detail: BlockDetail }) {
  const { t } = useTranslation('chapters');
  const words = useDiffWords();
  if (detail.fields.includes('type')) return <OldThenNew older={entry.older} newer={entry.newer} />;
  switch (detail.kind) {
    case 'text': {
      if (detail.text.rewritten) return <OldThenNew older={entry.older} newer={entry.newer} />;
      const code = blockOf(entry.newer).type === 'code';
      return (
        <>
          <p className={code ? styles.code : styles.text}>
            <Words text={detail.text} />
          </p>
          {detail.caption ? <Labelled label={t('editor.history.caption')} text={detail.caption} /> : null}
        </>
      );
    }
    case 'list':
      return (
        <ul className={styles.text}>
          {detail.items.map((item, i) => (
            <li key={i} style={{ marginInlineStart: `${(item.newer ?? item.older)!.depth}em` }}>
              <Words text={item.text} />
            </li>
          ))}
        </ul>
      );
    case 'table':
      return (
        <>
          <Labelled label={t('editor.history.caption')} text={detail.caption} />
          <section className={styles.tableScroll} aria-label={t('editor.history.tableLabel')} tabIndex={0}>
            <table className={styles.table}>
              <tbody>
                {detail.rows.map((row, i) => (
                  <tr key={i} data-kind={row.status}>
                    <th scope="row">
                      {row.status === 'same' ? null : (
                        <>
                          <span aria-hidden="true">{SIGNS[row.status]}</span>
                          <span className={styles.visuallyHidden}>{words.row[row.status]}</span>
                        </>
                      )}
                    </th>
                    {row.cells.map((cell, column) => (
                      <td key={column}>
                        <Words text={cell} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      );
    case 'image':
      return (
        <>
          {detail.fields.includes('file') ? (
            <>
              <Picture block={entry.older} label={`− ${t('editor.history.olderImage')}`} />
              <Picture block={entry.newer} label={`+ ${t('editor.history.newerImage')}`} />
            </>
          ) : (
            <Picture block={entry.newer} label="" />
          )}
          <Labelled label={t('editor.history.caption')} text={detail.caption} />
          {differs(detail.alt) ? <Labelled label={t('editor.history.alt')} text={detail.alt} /> : null}
        </>
      );
  }
}

const BlockChange = memo(function BlockChange({ entry, detail }: { entry: BlockEntry; detail: BlockDetail }) {
  const { t } = useTranslation('chapters');
  const words = useDiffWords();
  const kind = entry.status as Kind;
  const type = blockOf(entry.newer ?? entry.older).type;
  const known = KINDS.find((k) => k === type) ?? 'other';
  const title = t('editor.history.change', {
    status: words.status[kind],
    kind: words.kind[known],
  });
  const notes = [
    ...(entry.status === 'changed' && entry.moved ? [t('editor.history.alsoMoved')] : []),
    ...(detail.wordsAdded ? [t('editor.history.wordsAdded', { count: detail.wordsAdded })] : []),
    ...(detail.wordsRemoved ? [t('editor.history.wordsRemoved', { count: detail.wordsRemoved })] : []),
    ...(entry.status === 'changed' && detail.fields.includes('file') ? [t('editor.history.otherFile')] : []),
    // Named only when no word shows it: spaces, an empty cell or item.
    ...(entry.status === 'changed' && detail.fields.some((f) => COMPARED_PARTS.includes(f))
      ? [t('editor.history.spacingChanged')]
      : []),
    ...(entry.status === 'changed' &&
    detail.fields.some((f) => f !== 'file' && f !== 'type' && !COMPARED_PARTS.includes(f))
      ? [t('editor.history.otherSetting')]
      : []),
  ];
  return (
    <ChangeBox kind={kind} title={title} {...(notes.length ? { detail: notes.join(', ') } : null)}>
      {entry.status === 'changed' ? (
        <Changed entry={entry} detail={detail} />
      ) : (
        <div className={styles.whole} data-kind={entry.status}>
          {entry.status === 'moved' ? (
            <Blocks blocks={[entry.newer]} />
          ) : (
            <>
              <p className={styles.visuallyHidden}>{words.said[entry.status as 'added' | 'removed']}</p>
              <Blocks blocks={[entry.status === 'added' ? entry.newer : entry.older]} />
            </>
          )}
        </div>
      )}
    </ChangeBox>
  );
});

/** A run of unchanged blocks: folded, opened on a press. */
function Unchanged({ entries }: { entries: readonly BlockEntry[] }) {
  const { t } = useTranslation('chapters');
  const [open, setOpen] = useState(false);
  const blocks = entries.map((e) => e.newer);
  if (entries.length === 1) return <Blocks blocks={blocks} />;
  const label = t('editor.history.unchanged', { count: entries.length });
  return (
    <>
      <div>
        <Button variant="quiet" aria-expanded={open} onPress={() => setOpen(!open)}>
          {label} · {open ? t('editor.history.hide') : t('editor.history.show')}
        </Button>
      </div>
      {open ? <Blocks blocks={blocks} /> : null}
    </>
  );
}

/** The blocks of one subchapter in reading order, the changes between the unchanged runs. */
function Rows({ entries }: { entries: readonly BlockEntry[] }) {
  const { t } = useTranslation('chapters');
  const changed = useMemo(() => entries.filter((e) => e.status !== 'unchanged'), [entries]);
  const details = useDetails(changed);
  const rows: ReactNode[] = [];
  let run: BlockEntry[] = [];
  const endRun = () => {
    if (run.length) rows.push(<Unchanged key={run[0]!.id} entries={run} />);
    run = [];
  };
  let at = 0;
  for (const entry of entries) {
    if (entry.status === 'unchanged') {
      run.push(entry);
      continue;
    }
    endRun();
    const detail = details[at++];
    // The rest comes with the next slice.
    if (!detail) {
      rows.push(
        <p key="rest" role="status" className={styles.muted}>
          {t('editor.history.comparing')}
        </p>,
      );
      return rows;
    }
    rows.push(<BlockChange key={entry.id} entry={entry} detail={detail} />);
  }
  endRun();
  return rows;
}

const whole = (s: SubchapterEntry) => s.status === 'added' || s.status === 'removed';

/** What counts as changes of a subchapter: a whole added or removed one is one. */
const changesOf = (s: SubchapterEntry, entries: readonly BlockEntry[]) =>
  whole(s)
    ? 1
    : entries.filter((e) => e.status !== 'unchanged').length +
      (s.model ? 1 : 0) +
      (s.mainArea ? 1 : 0) +
      (s.moved ? 1 : 0);

/** A value that changed, old and new. */
function Value({ label, older, newer }: { label: string; older: string; newer: string }) {
  const { t } = useTranslation('chapters');
  // An empty side was not removed or added: it is said to be none.
  const side = (kind: 'added' | 'removed', value: string) =>
    value ? <Mark kind={kind}>{value}</Mark> : <span>{t('editor.history.noArea')}</span>;
  return (
    <ChangeBox kind="changed" title={label}>
      <p className={styles.text}>
        {side('removed', older)} <span aria-hidden="true">→</span> {side('added', newer)}
      </p>
    </ChangeBox>
  );
}

function Subchapter({
  subchapter: s,
  entries,
  count,
  left,
  startsOpen,
  older,
  newer,
  names,
}: {
  subchapter: SubchapterEntry;
  entries: readonly BlockEntry[];
  count: number;
  /** Blocks moved from here to another subchapter. */
  left: number;
  startsOpen: boolean;
  older: ComparedState;
  newer: ComparedState;
  names: VersionNames;
}) {
  const { t } = useTranslation('chapters');
  const words = useDiffWords();
  const [open, setOpen] = useState(startsOpen);
  const titleId = useId();
  const title =
    s.id === null ? t('editor.history.intro') : (s.title.newer ?? s.title.older) || t('editor.history.untitled');
  const status =
    s.status === 'added'
      ? t('editor.history.subchapterAdded')
      : s.status === 'removed'
        ? t('editor.history.subchapterRemoved')
        : count
          ? t('editor.history.count', { count })
          : t('editor.history.noChange');
  const areaText = (
    state: ComparedState,
    heading: string | null,
    area: { textureId: string; areaId: string } | null,
  ) =>
    area
      ? names.area((heading && state.subchapterModels[heading]) || state.mainModelId, area.textureId, area.areaId)
      : t('editor.history.noArea');
  // The subchapter's own heading is its title above; it is shown again only when it changed.
  const own = useMemo(() => entries.filter((e) => !(e.id === s.id && e.status === 'unchanged')), [entries, s.id]);
  const body = () => {
    if (whole(s)) {
      const kind = s.status as 'added' | 'removed';
      return (
        <ChangeBox kind={kind} title={words.status[kind]}>
          <div className={styles.whole} data-kind={kind}>
            <p className={styles.visuallyHidden}>{words.said[kind]}</p>
            {/* Its heading is the section's title. */}
            <Blocks blocks={entries.filter((e) => e.id !== s.id).map((e) => (kind === 'added' ? e.newer : e.older))} />
          </div>
        </ChangeBox>
      );
    }
    return (
      <>
        {s.moved ? <ChangeBox kind="moved" title={t('editor.history.place')} /> : null}
        {left ? <ChangeBox kind="moved" title={t('editor.history.movedAway', { count: left })} /> : null}
        {s.model ? (
          <Value
            label={t('editor.history.model')}
            older={s.model.older ? names.model(s.model.older) : t('editor.history.noModel')}
            newer={s.model.newer ? names.model(s.model.newer) : t('editor.history.noModel')}
          />
        ) : null}
        {s.mainArea ? (
          <Value
            label={t('editor.history.mainArea')}
            older={areaText(older, s.olderId, s.mainArea.older)}
            newer={areaText(newer, s.newerId, s.mainArea.newer)}
          />
        ) : null}
        <Rows entries={own} />
      </>
    );
  };
  return (
    <section className={styles.subchapter} aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.panelTitle}>
        {title} <span className={styles.muted}>· {status}</span>
      </h3>
      {startsOpen ? null : (
        // Stays on the page once opened: the keyboard stays on it.
        <div>
          <Button variant="secondary" aria-expanded={open} onPress={() => setOpen(!open)}>
            {open ? t('editor.history.close', { title }) : t('editor.history.open', { count, title })}
          </Button>
        </div>
      )}
      {open ? body() : null}
    </section>
  );
}

/** CH-082: the difference of two states of the chapter, in one text, by subchapters. */
export function VersionDiff({
  diff,
  older,
  newer,
  names,
}: {
  diff: ChapterDiff;
  older: ComparedState;
  newer: ComparedState;
  names: VersionNames;
}) {
  const { t } = useTranslation('chapters');
  const parts = useMemo(() => {
    const byId = new Map(diff.blocks.map((b) => [b.id, b]));
    return diff.subchapters.map((s) => {
      const entries = s.blockIds.map((id) => byId.get(id)!);
      const left = whole(s)
        ? 0
        : diff.blocks.filter(
            (b) =>
              b.moved &&
              b.olderSubchapter === s.id &&
              b.newerSubchapter !== s.id &&
              b.olderId !== null &&
              b.newerId !== null,
          ).length;
      return { subchapter: s, entries, left, count: changesOf(s, entries) + left };
    });
  }, [diff]);
  const data = [
    ...(diff.name ? [{ label: t('editor.history.chapterName'), ...diff.name }] : []),
    ...(diff.description ? [{ label: t('editor.history.description'), ...diff.description }] : []),
    ...(diff.mainModel
      ? [
          {
            label: t('editor.history.defaultModel'),
            older: names.model(diff.mainModel.older),
            newer: names.model(diff.mainModel.newer),
          },
        ]
      : []),
  ];
  const total = data.length + parts.reduce((n, p) => n + p.count, 0);
  if (total === 0) return <p role="status">{t('editor.history.identical')}</p>;
  const many = total > MANY_CHANGES;
  const first = new Set(
    parts
      .filter((p) => p.count > 0)
      .slice(0, OPENED_OF_MANY)
      .map((p) => p.subchapter),
  );
  return (
    <>
      {many ? <p className={styles.muted}>{t('editor.history.long')}</p> : null}
      {data.length ? (
        <section className={styles.subchapter}>
          <h3 className={styles.panelTitle}>{t('editor.history.chapterData')}</h3>
          {data.map((d) => (
            <Value key={d.label} {...d} />
          ))}
        </section>
      ) : null}
      {parts.map((p) => (
        <Subchapter
          key={p.subchapter.id ?? ''}
          {...p}
          startsOpen={!many || p.count === 0 || first.has(p.subchapter)}
          older={older}
          newer={newer}
          names={names}
        />
      ))}
    </>
  );
}
