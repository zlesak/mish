// Reader of chapter content (R34): blocks become React elements, inline HTML is parsed by the one whitelist
// (`parseInline`) into React elements. Raw HTML is never injected (VO-04, the lint rule has no exceptions here), so even
// a document that was never sanitized cannot inject markup: unknown tags, attributes and URLs never reach the DOM.
import { isAllowedImageUrl, isExternalHref, parseInline } from '@mish/content';
import type {
  AreaRef,
  ChapterContent,
  ContentBlock,
  InlineNode,
  ListBlock,
  ListCounterType,
  ListItem,
} from '@mish/content';
import { createElement, Fragment, useMemo, type ReactNode } from 'react';
import { readableBlocks } from './coerce.js';
import styles from './ContentView.module.css';

export interface ContentViewProps {
  content: ChapterContent;
  /**
   * Whether an area link points at an area that exists now. A link to an area that is gone (or when the reader cannot
   * tell) is plain text, not an error (#49, student view). Without it every area link is plain text.
   */
  isAreaAvailable?: (area: AreaRef) => boolean;
  /** Called when the reader activates an area link (click, Enter, Space): highlight the area in the scene. */
  onAreaSelect?: (area: AreaRef) => void;
  /**
   * Header level 1 of the content becomes this HTML heading level; the page's own h1 is the chapter title (#39).
   * Default 2.
   */
  topHeadingLevel?: 2 | 3;
  /**
   * Whether an image source may load. Default: the chapter rule (`isAllowedImageUrl`, a checked data URL). Trusted
   * static content that ships with the release (the documentation, M2-13) passes its own check for same-origin files;
   * chapter content never does.
   */
  isImageAllowed?: (url: string) => boolean;
  /** Prefix of the element ids of headers (outline links: `#${idPrefix}${blockId}`). Default `content-`. */
  idPrefix?: string;
  className?: string;
}

interface InlineOptions {
  isAreaAvailable?: ((area: AreaRef) => boolean) | undefined;
  onAreaSelect?: ((area: AreaRef) => void) | undefined;
}

/**
 * Children passed as arguments, not as an array: the content has no ids below the block level and its order never
 * changes within one render, so React needs no keys for them.
 */
const el = (type: string, props: Record<string, unknown> | null, children: readonly ReactNode[]) =>
  createElement(type, props, ...children);

function renderNodes(nodes: readonly InlineNode[], options: InlineOptions): ReactNode[] {
  return nodes.map((node) => {
    switch (node.kind) {
      case 'text':
        return node.text;
      case 'br':
        return createElement('br');
      case 'format':
        return el(node.tag, null, renderNodes(node.children, options));
      case 'link':
        return el(
          'a',
          { href: node.href, rel: isExternalHref(node.href) ? 'noopener noreferrer' : undefined },
          renderNodes(node.children, options),
        );
      case 'area': {
        const children = renderNodes(node.children, options);
        const { onAreaSelect, isAreaAvailable } = options;
        if (!onAreaSelect || !isAreaAvailable?.(node.area)) return el('span', null, children);
        const area = node.area;
        const swatch = createElement('span', {
          className: styles['swatch'],
          style: { backgroundColor: area.color },
          'aria-hidden': true,
        });
        return el('button', { type: 'button', className: styles['areaLink'], onClick: () => onAreaSelect(area) }, [
          swatch,
          ...children,
        ]);
      }
    }
  });
}

/** Inline HTML through the whitelist into React elements. */
export function InlineContent({ html, ...options }: { html: string } & InlineOptions) {
  const nodes = useMemo(() => parseInline(html), [html]);
  return el(Fragment as unknown as string, null, renderNodes(nodes, options));
}

const COUNTER_CLASS: Readonly<Record<ListCounterType, string | undefined>> = {
  numeric: undefined,
  'lower-roman': styles['lowerRoman'],
  'upper-roman': styles['upperRoman'],
  'lower-alpha': styles['lowerAlpha'],
  'upper-alpha': styles['upperAlpha'],
};

function List({
  block,
  items,
  start,
  options,
}: {
  block: ListBlock;
  items: ListItem[];
  start?: number;
  options: InlineOptions;
}): ReactNode {
  const ordered = block.data.style === 'ordered';
  const counter = ordered ? COUNTER_CLASS[block.data.meta?.counterType ?? 'numeric'] : undefined;
  const className = [styles['list'], counter].filter(Boolean).join(' ');
  const children: ReactNode[] = items.map((item) =>
    el('li', null, [
      createElement(InlineContent, { html: item.content, ...options }),
      item.items.length > 0 && createElement(List, { block, items: item.items, options }),
    ]),
  );
  return ordered ? el('ol', { className, start }, children) : el('ul', { className }, children);
}

const hasText = (html: string | undefined) => !!html && parseInline(html).length > 0;

function Block({
  block,
  options,
  topHeadingLevel,
  idPrefix,
  isImageAllowed,
}: {
  block: ContentBlock;
  options: InlineOptions;
  topHeadingLevel: number;
  idPrefix: string;
  isImageAllowed: (url: string) => boolean;
}) {
  const inline = (html: string) => <InlineContent html={html} {...options} />;
  switch (block.type) {
    case 'paragraph':
      return hasText(block.data.text) ? <p>{inline(block.data.text)}</p> : null;
    case 'header': {
      const level = Math.min(6, block.data.level + topHeadingLevel - 1);
      return createElement(`h${level}`, { id: `${idPrefix}${block.id}` }, inline(block.data.text));
    }
    case 'list':
      return <List block={block} items={block.data.items} start={block.data.meta?.start} options={options} />;
    case 'quote': {
      const quote = (
        <blockquote
          className={[styles['quote'], block.data.alignment === 'center' ? styles['center'] : undefined]
            .filter(Boolean)
            .join(' ')}
        >
          {inline(block.data.text)}
        </blockquote>
      );
      return hasText(block.data.caption) ? (
        <figure className={styles['figure']}>
          {quote}
          <figcaption className={styles['caption']}>{inline(block.data.caption)}</figcaption>
        </figure>
      ) : (
        quote
      );
    }
    case 'table': {
      const head = block.data.withHeadings ? block.data.content[0] : undefined;
      const body = block.data.withHeadings ? block.data.content.slice(1) : block.data.content;
      const captionId = `${idPrefix}${block.id}-caption`;
      const caption = hasText(block.data.caption);
      const headRow =
        head &&
        el(
          'tr',
          null,
          head.map((cell) => el('th', { scope: 'col' }, [inline(cell)])),
        );
      const thead = headRow && <thead>{headRow}</thead>;
      const tbody = el(
        'tbody',
        null,
        body.map((row) =>
          el(
            'tr',
            null,
            row.map((cell) => el('td', null, [inline(cell)])),
          ),
        ),
      );
      return (
        // A wide table scrolls inside its own box at 320 px (WCAG 1.4.10); the box is focusable so a keyboard can scroll it.
        <div
          className={styles['scroll']}
          tabIndex={0}
          role={caption ? 'region' : undefined}
          aria-labelledby={caption ? captionId : undefined}
        >
          <table className={styles['table']}>
            {caption && (
              <caption id={captionId} className={styles['caption']}>
                {inline(block.data.caption!)}
              </caption>
            )}
            {thead}
            {tbody}
          </table>
        </div>
      );
    }
    case 'code':
      return (
        <pre className={styles['code']} tabIndex={0}>
          <code>{block.data.code}</code>
        </pre>
      );
    case 'image': {
      // The renderer checks the source again: a document that bypassed the schema cannot load anything else. An image
      // by id (R58) is shown once the caller has resolved it to an allowed `blob:` URL (useChapterImages); until then
      // or when it cannot load, the block is skipped like any image that is not allowed.
      const url = 'url' in block.data.file ? block.data.file.url : undefined;
      if (url === undefined || !isImageAllowed(url)) return null;
      return (
        <figure className={styles['figure']}>
          <img
            className={[styles['image'], block.data.withBorder ? styles['bordered'] : undefined]
              .filter(Boolean)
              .join(' ')}
            src={url}
            width={block.data.width}
            height={block.data.height}
            alt={block.data.alt ?? ''}
            loading="lazy"
            decoding="async"
          />
          {hasText(block.data.caption) && (
            <figcaption className={styles['caption']}>{inline(block.data.caption)}</figcaption>
          )}
        </figure>
      );
    }
    case 'unconverted':
      return <p>{block.data.text}</p>;
    default:
      // A block type this version does not know (stored by a newer editor) is skipped, not rendered raw.
      return null;
  }
}

/** Chapter content for reading. */
export function ContentView({
  content,
  isAreaAvailable,
  onAreaSelect,
  topHeadingLevel = 2,
  idPrefix = 'content-',
  isImageAllowed = isAllowedImageUrl,
  className,
}: ContentViewProps) {
  const options: InlineOptions = { isAreaAvailable, onAreaSelect };
  return (
    <div className={[styles['content'], className].filter(Boolean).join(' ')}>
      {readableBlocks(content).map((block) => (
        <Block
          key={block.id}
          block={block}
          options={options}
          topHeadingLevel={topHeadingLevel}
          idPrefix={idPrefix}
          isImageAllowed={isImageAllowed}
        />
      ))}
    </div>
  );
}
