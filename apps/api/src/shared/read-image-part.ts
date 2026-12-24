import busboy from 'busboy';
import type { Request } from 'express';
import { err, ok, type AppError, type Result } from '@mish/service-kit';
import { onRequestLost } from './request-lost';

/**
 * Reads the single `file` part of a multipart picture upload into memory, at most `max` bytes (else `tooLarge`); an
 * empty part is IMAGE_INVALID.
 */
export function readImagePart(request: Request, max: number, tooLarge: AppError): Promise<Result<Buffer, AppError>> {
  return new Promise((resolve) => {
    let bb: busboy.Busboy;
    try {
      bb = busboy({ headers: request.headers, limits: { files: 1, fields: 0, parts: 1, fileSize: max + 1 } });
    } catch {
      return resolve(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MULTIPART_INVALID' }] }));
    }
    let done = false;
    let fileSeen = false;
    const settle = (r: Result<Buffer, AppError>) => {
      if (done) return;
      done = true;
      resolve(r);
    };
    bb.on('file', (field, stream) => {
      // First: a body that ends early fails this stream on every path below, also the ones that only drain it.
      stream.on('error', () => undefined);
      if (field !== 'file' || done) {
        stream.resume();
        return settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] }));
      }
      fileSeen = true;
      const parts: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size <= max) return void parts.push(chunk);
        // Over the limit: busboy cuts the part at max + 1 bytes and discards the rest of the body as it arrives; the
        // answer (413) comes when the body ends, so the client sees it instead of a reset while still sending.
        parts.length = 0;
      });
      stream.on('end', () => {
        if (size > max) return settle(err(tooLarge));
        if (size === 0)
          return settle(err({ code: 'IMAGE_INVALID', errors: [{ pointer: '/file', code: 'FILE_EMPTY' }] }));
        settle(ok(Buffer.concat(parts)));
      });
      stream.on('error', () =>
        settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] })),
      );
    });
    bb.on('error', () =>
      settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MULTIPART_INVALID' }] })),
    );
    bb.on('close', () => {
      if (!fileSeen) settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] }));
    });
    // Far over the limit (the gateway has its own limit; this bounds a client that reaches the app directly): answer now and stop
    // reading; the controller closes the connection with the answer.
    let received = 0;
    request.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received <= 2 * max || done) return;
      settle(err(tooLarge));
      request.unpipe(bb);
      request.pause();
    });
    onRequestLost(request, () =>
      settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] })),
    );
    request.pipe(bb);
  });
}
