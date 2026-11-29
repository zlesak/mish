import { SaxesParser } from 'saxes';
import { ArchiveRejectedError, IMPORT_LIMITS, type ImportLimits } from './limits';

// imsmanifest.xml of a Moodle (IMS content package) export, read as a stream of events (saxes): no DOM, no DTD.
// A DOCTYPE refuses the manifest (as the old parser's disallow-doctype-decl did), only the XML entities are known, so
// nothing expands. Elements, depth, attributes per element and the kept text are capped (IMPORT_LIMITS), so memory is
// the capped result plus saxes' buffer of one token, and time is linear in the manifest.
//
// The structure follows the old MoodleZipParser (CH-025, CH-028), which used DOM getElementsByTagName:
// - chapter title = the first <title> anywhere inside the first <organization>;
// - every <item> in document order (any depth, any organization) is a candidate, its title the first direct <title>
//   child, its `order` the index among all items (CH-028 "pořadí podle manifestu od 0");
// - the first <resource> with the item's identifierref gives the HTML path (xml:base + href) and the <file> hrefs.
// Element names are matched without a namespace prefix.

export interface ManifestItem {
  readonly identifierRef: string;
  readonly title: string;
  readonly order: number;
}

export interface ManifestResource {
  readonly base: string;
  readonly href: string;
  readonly files: readonly string[];
}

export interface Manifest {
  readonly title: string | null;
  readonly items: readonly ManifestItem[];
  readonly resources: ReadonlyMap<string, ManifestResource>;
}

/** Kept characters of one title (a chapter name has at most 200; the rest is dropped). */
const MAX_TITLE_CHARS = 1000;
const MAX_ATTRIBUTES = 64;
const MAX_ATTRIBUTE_CHARS = 2048;

const localName = (name: string) => name.slice(name.indexOf(':') + 1);
const refuse = (detail: string): never => {
  throw new ArchiveRejectedError('notMoodleExport', `manifest: ${detail}`);
};

export function parseManifest(xml: string, limits: ImportLimits = IMPORT_LIMITS): Manifest {
  const parser = new SaxesParser({ xmlns: false, position: false });
  interface Frame {
    readonly name: string;
    /** Index of the item this element is (for <item>), else -1. */
    readonly item: number;
    /** For <title>: where its text goes. */
    readonly titleOf: ('org' | number)[];
  }
  const stack: Frame[] = [];
  let elements = 0;
  let attributes = 0;
  let organizationDepth = -1; // depth of the first <organization> while it is open
  let organizationSeen = false;
  let orgTitle: string | null = null;
  let orgTitleOpen = false;
  const items: { identifierRef: string; title: string | null; order: number }[] = [];
  let order = 0;
  const resources = new Map<string, ManifestResource>();
  let currentResource: { id: string; base: string; href: string; files: string[] } | null = null;
  let fileRefs = 0;
  const texts = new Map<'org' | number, string>();

  parser.on('doctype', () => refuse('DOCTYPE is not allowed'));
  parser.on('opentagstart', () => {
    if (++elements > limits.manifestElements) refuse('too many elements');
    if (stack.length >= limits.manifestDepth) refuse('too deep');
    attributes = 0;
  });
  parser.on('attribute', (attr) => {
    if (++attributes > MAX_ATTRIBUTES) refuse('too many attributes');
    if (attr.value.length > MAX_ATTRIBUTE_CHARS) refuse('attribute too long');
  });
  parser.on('opentag', (tag) => {
    const name = localName(tag.name);
    const attrs = tag.attributes as Record<string, string>;
    const parent = stack[stack.length - 1];
    let item = -1;
    const titleOf: ('org' | number)[] = [];
    if (name === 'organization' && !organizationSeen) {
      organizationSeen = true;
      organizationDepth = stack.length;
    } else if (name === 'item') {
      item = items.length;
      // Every item counts for `order`, also those without identifierref (the old loop index).
      items.push({ identifierRef: (attrs['identifierref'] ?? '').trim(), title: null, order: order++ });
    } else if (name === 'title') {
      if (organizationDepth !== -1 && orgTitle === null && !orgTitleOpen) {
        orgTitleOpen = true;
        titleOf.push('org');
      }
      if (parent && parent.item !== -1 && items[parent.item]!.title === null && !texts.has(parent.item))
        titleOf.push(parent.item);
      for (const target of titleOf) texts.set(target, '');
    } else if (name === 'resource') {
      const id = attrs['identifier'] ?? '';
      currentResource = resources.has(id)
        ? null
        : { id, base: attrs['xml:base'] ?? '', href: attrs['href'] ?? '', files: [] };
    } else if (name === 'file' && currentResource) {
      if (++fileRefs > limits.entries * 4) refuse('too many file references');
      currentResource.files.push(attrs['href'] ?? '');
    }
    // saxes emits `closetag` for a self-closing element too, so every element is pushed and popped there.
    stack.push({ name, item, titleOf });
  });
  parser.on('text', (text) => {
    for (const frame of stack) {
      for (const target of frame.titleOf) {
        const sofar = texts.get(target) ?? '';
        if (sofar.length < MAX_TITLE_CHARS) texts.set(target, sofar + text.slice(0, MAX_TITLE_CHARS - sofar.length));
      }
    }
  });
  function close(frame: Frame): void {
    for (const target of frame.titleOf) {
      const text = (texts.get(target) ?? '').trim();
      if (target === 'org') {
        orgTitle = text;
        orgTitleOpen = false;
      } else items[target]!.title = text;
    }
    if (frame.name === 'organization' && organizationDepth === stack.length) organizationDepth = -1;
    if (frame.name === 'resource' && currentResource) {
      resources.set(currentResource.id, {
        base: currentResource.base,
        href: currentResource.href,
        files: currentResource.files,
      });
      currentResource = null;
    }
  }
  parser.on('closetag', () => {
    const frame = stack.pop();
    if (frame) close(frame);
  });
  parser.on('error', (e) => refuse(e.message));
  try {
    parser.write(xml).close();
  } catch (e) {
    if (e instanceof ArchiveRejectedError) throw e;
    refuse((e as Error).message);
  }
  return {
    title: orgTitle,
    items: items.map((i) => ({ identifierRef: i.identifierRef, title: i.title ?? '', order: i.order })),
    resources,
  };
}
