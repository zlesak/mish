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
  WorkCredit,
} from '@mish/content';
import { createElement, Fragment, useMemo, type MouseEvent, type ReactNode } from 'react';
import { readableBlocks } from './coerce.js';
import styles from './ContentView.module.css';

/** What a caller needs to draw a stored chapter image (R58): the id, the reserved size and the text for screen readers. */
export interface ImageByIdProps {
  imageId: string;
  /** Class of the `<img>` (the renderer's own look); the caller passes it on. */
  className: string;
  width?: number | undefined;
  height?: number | undefined;
  alt: string;
}

export interface ContentViewProps {
  content: ChapterContent;
  /**
   * The colour of the linked area in the model's current areas (CH-037: the link names the area by its stable id, the
   * colour comes from the model now), or null when the area is gone (or the reader cannot tell): then the link is plain
   * text, not an error (#49, student view). Without it every area link is plain text.
   */
  areaColor?: (area: AreaRef) => string | null;
  /** Called when the reader activates an area link (click, Enter, Space): highlight the area in the scene. */
  onAreaSelect?: (area: AreaRef, term: Element) => void;
  /** Whether the linked area is the selected one in the scene: its link is marked (`aria-pressed`). */
  areaSelected?: (area: AreaRef) => boolean;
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
  /**
   * Draws an image stored by id (R58). `<img src>` cannot send the token, so the caller (the chapters remote) loads
   * the file with it and shows a `blob:` URL, lazily; the renderer only reserves the place and passes the size
   * (`width`/`height` against layout shift). Without it an image by id is skipped, as one that cannot load.
   */
  renderImage?: (props: ImageByIdProps) => ReactNode;
  /**
   * Draws the origin of a picture's work under its caption (CH-069). Its texts are the caller's, as the renderer has
   * no catalogue; without it nothing is shown.
   */
  renderImageCredit?: (credit: WorkCredit) => ReactNode;
  /**
   * Called instead of the browser's navigation when the reader opens a link inside the application (a relative
   * address such as `/chapters/ch-1`, R59, CH-035): the host routes it without a page load. Modified clicks (new tab,
   * download) and links to other origins are left to the browser.
   */
  onNavigate?: (href: string) => void;
  /** Prefix of the element ids of headers (outline links: `#${idPrefix}${blockId}`). Default `content-`. */
  idPrefix?: string;
  className?: string;
}

interface InlineOptions {
  areaColor?: ((area: AreaRef) => string | null) | undefined;
  onAreaSelect?: ((area: AreaRef, term: Element) => void) | undefined;
  areaSelected?: ((area: AreaRef) => boolean) | undefined;
  onNavigate?: ((href: string) => void) | undefined;
}

/** A link inside the application: relative to the origin (`/chapters/x`), not `//host` or `/\\host`. */
export const isInternalPath = (href: string) => href.startsWith('/') && !/^\/[\\/]/.test(href);

function openInternal(href: string, onNavigate: (href: string) => void) {
  return (event: MouseEvent) => {
    // New tab, new window, download: the browser's own behaviour, as for any link.
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    onNavigate(href);
  };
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
          {
            href: node.href,
            rel: isExternalHref(node.href) ? 'noopener noreferrer' : undefined,
            onClick:
              options.onNavigate && isInternalPath(node.href) ? openInternal(node.href, options.onNavigate) : undefined,
          },
          renderNodes(node.children, options),
        );
      case 'area': {
        const children = renderNodes(node.children, options);
        const { onAreaSelect, areaColor } = options;
        const color = onAreaSelect ? (areaColor?.(node.area) ?? null) : null;
        if (!onAreaSelect || color === null) return el('span', null, children);
        const area = node.area;
        const swatch = createElement('span', {
          className: styles['swatch'],
          style: { backgroundColor: color },
          'aria-hidden': true,
        });
        const props = {
          type: 'button',
          className: styles['areaLink'],
          'aria-pressed': options.areaSelected?.(area),
          onClick: (event: MouseEvent) => onAreaSelect(area, event.currentTarget as Element),
        };
        return el('button', props, [swatch, ...children]);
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
  renderImage,
  renderImageCredit,
}: {
  block: ContentBlock;
  options: InlineOptions;
  topHeadingLevel: number;
  idPrefix: string;
  isImageAllowed: (url: string) => boolean;
  renderImage: ContentViewProps['renderImage'];
  renderImageCredit: ContentViewProps['renderImageCredit'];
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
          head.map((cell) => el('th', { scope: 'col' }, [el('span', { className: styles['cell'] }, [inline(cell)])])),
        );
      const thead = headRow && <thead>{headRow}</thead>;
      const tbody = el(
        'tbody',
        null,
        body.map((row) =>
          el(
            'tr',
            null,
            row.map((cell) => el('td', null, [el('span', { className: styles['cell'] }, [inline(cell)])])),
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
      // by id (R58) is drawn by the caller's `renderImage` (token, `blob:` URL); without one, or when it cannot load,
      // the block is skipped like any image that is not allowed.
      const imageClass = [styles['image'], block.data.withBorder ? styles['bordered'] : undefined]
        .filter(Boolean)
        .join(' ');
      let picture: ReactNode = null;
      if ('imageId' in block.data.file) {
        picture =
          renderImage?.({
            imageId: block.data.file.imageId,
            className: imageClass,
            width: block.data.width,
            height: block.data.height,
            alt: block.data.alt ?? '',
          }) ?? null;
      } else if (isImageAllowed(block.data.file.url)) {
        picture = (
          <img
            className={imageClass}
            src={block.data.file.url}
            width={block.data.width}
            height={block.data.height}
            alt={block.data.alt ?? ''}
            loading="lazy"
            decoding="async"
          />
        );
      }
      if (picture === null) return null;
      return (
        <figure className={styles['figure']}>
          {picture}
          {block.data.credit && renderImageCredit ? (
            // The caption keeps its own look; the credit under it has the quiet one of its line.
            <figcaption>
              {hasText(block.data.caption) && <div className={styles['caption']}>{inline(block.data.caption)}</div>}
              {/* Not a part of the text the reader searches (CH-069). */}
              <div data-search-skip="">{renderImageCredit(block.data.credit)}</div>
            </figcaption>
          ) : (
            hasText(block.data.caption) && (
              <figcaption className={styles['caption']}>{inline(block.data.caption)}</figcaption>
            )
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
  areaColor,
  onAreaSelect,
  areaSelected,
  topHeadingLevel = 2,
  idPrefix = 'content-',
  isImageAllowed = isAllowedImageUrl,
  renderImage,
  renderImageCredit,
  onNavigate,
  className,
}: ContentViewProps) {
  const options: InlineOptions = { areaColor, onAreaSelect, areaSelected, onNavigate };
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
          renderImage={renderImage}
          renderImageCredit={renderImageCredit}
        />
      ))}
    </div>
  );
}
