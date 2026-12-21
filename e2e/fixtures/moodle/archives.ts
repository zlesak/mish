// Moodle archives of the import e2e (M2-11), generated at run time from the API's test builders (zip.fixture.ts), so no
// archive (and no user content) is ever committed: a small book with an image, a hostile SVG, a video and an H5P iframe,
// and a refused archive with a path that leaves the archive (zip slip).
import { bookArchive, buildZip, manifest } from '../../../apps/api/tests/modules/chapters/import/zip.fixture';

export interface ArchiveFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** The book "Kosti lebky": 2 subchapters, 4 images (one linked), an SVG cleaned, a video and an H5P not converted. */
export const book = (): ArchiveFile => ({
  name: 'kosti-lebky.zip',
  mimeType: 'application/zip',
  buffer: bookArchive(),
});
export const BOOK_TITLE = 'Kosti lebky';

/** A ZIP with `../../etc/passwd`: refused as ARCHIVE_REJECTED `unsafePath`, no chapter. */
export const zipSlip = (): ArchiveFile => ({
  name: 'zip-slip.zip',
  mimeType: 'application/zip',
  buffer: buildZip([
    {
      name: 'imsmanifest.xml',
      data: manifest({ items: [{ ref: 'r1', title: 'A' }], resources: [{ id: 'r1', href: 'p.html' }] }),
    },
    { name: 'p.html', data: '<p>x</p>' },
    { name: '../../etc/passwd', data: 'root:x:0:0' },
  ]),
});
