// OBJ checks (#44 "OBJ nesmí odkazovat na cizí soubory"): an OBJ may name a material library (`mtllib`), but the viewer
// never loads it (OBJLoader ignores it, MTL uploads are not accepted), and the server never resolves any reference. A
// reference that is a PATH or URL (`/`, `\`, `..`, `scheme:`) is refused: nothing outside the uploaded files is ever
// named. A plain file name (Blender's default `mtllib femur.mtl`, the reference model) is only a warning, otherwise the
// real models of the old system would be refused. No vertices or no faces = a damaged file; no `vt` = a warning, the
// texture cannot be mapped.
import type { FileFinding } from './types.js';

/** Directives that name another file. */
const FILE_DIRECTIVES = new Set(['mtllib', 'call', 'csh', 'maplib', 'usemap', 'shadow_obj', 'trace_obj']);

const isPathOrUrl = (ref: string) => /[/\\]|\.\.|^[a-z][a-z0-9+.-]*:/i.test(ref);

/** Incremental OBJ inspector: feed decoded text chunks of any size (a 150 MB file is never held whole), then finish. */
export class ObjInspector {
  private carry = '';
  private lineNo = 0;
  private vertices = 0;
  private faces = 0;
  private texCoords = 0;
  private readonly external: number[] = [];
  private readonly libraries: number[] = [];
  /** A NUL byte: the type sniff saw only the first 64 KiB, the rest is binary (DEVCR-M2-4 NIT 3). */
  private binary = false;

  feed(chunk: string): void {
    if (chunk.includes(String.fromCharCode(0))) this.binary = true;
    let text = this.carry + chunk;
    // A "\r" at the chunk end may be the first half of "\r\n": hold it back, or line numbers would drift.
    const heldCr = text.endsWith('\r');
    if (heldCr) text = text.slice(0, -1);
    const lines = text.split(/\r\n|\r|\n/);
    // The last piece may be an incomplete line.
    this.carry = (lines.pop() ?? '') + (heldCr ? '\r' : '');
    for (const line of lines) this.line(line);
  }

  private line(raw: string): void {
    this.lineNo++;
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const [keyword = '', ...rest] = line.split(/\s+/);
    if (keyword === 'v') this.vertices++;
    else if (keyword === 'f') this.faces++;
    else if (keyword === 'vt') this.texCoords++;
    else if (FILE_DIRECTIVES.has(keyword)) {
      if (rest.length === 0 || rest.some(isPathOrUrl)) this.external.push(this.lineNo);
      else this.libraries.push(this.lineNo);
    }
  }

  finish(): FileFinding[] {
    if (this.carry !== '') for (const line of this.carry.split(/\r/)) if (line !== '') this.line(line);
    this.carry = '';
    const findings: FileFinding[] = [];
    for (const line of this.external.slice(0, 10))
      findings.push({ code: 'OBJ_EXTERNAL_REFERENCE', severity: 'error', params: { line } });
    if (this.binary || this.vertices === 0 || this.faces === 0)
      findings.push({ code: 'FILE_CORRUPTED', severity: 'error' });
    if (this.libraries.length > 0)
      findings.push({ code: 'OBJ_MATERIAL_IGNORED', severity: 'warning', params: { line: this.libraries[0]! } });
    if (this.vertices > 0 && this.texCoords === 0)
      findings.push({ code: 'OBJ_WITHOUT_TEXTURE_COORDS', severity: 'warning' });
    return findings;
  }
}

/** Convenience for a whole text. */
export function inspectObj(text: string): FileFinding[] {
  const inspector = new ObjInspector();
  inspector.feed(text);
  return inspector.finish();
}
