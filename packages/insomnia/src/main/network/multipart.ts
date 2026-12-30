if (process.type === 'renderer') {
  throw new Error('multipart.ts unavailable in renderer');
}

import crypto from 'crypto';
import fs from 'fs';
import { lookup } from 'mime-types';
import os from 'os';
import path from 'path';

import type { RequestBodyParameter } from '../../models/request';

export const DEFAULT_BOUNDARY = 'X-INSOMNIA-BOUNDARY';

interface Multipart {
  boundary: typeof DEFAULT_BOUNDARY;
  filePath: string;
  contentLength: number;
}

export async function buildMultipart(params: RequestBodyParameter[]) {
  return new Promise<Multipart>(async (resolve, reject) => {
    const filePath = path.join(os.tmpdir(), crypto.randomUUID() + '.body');
    // (the temporary folder can be everyone's: only this user may read the body)
    const writeStream = fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 });
    const lineBreak = '\r\n';
    let totalSize = 0;
    writeStream.once('error', reject);

    function addFile(path: string) {
      return new Promise<void>((resolve, reject) => {
        let size: number | undefined;

        try {
          size = fs.statSync(path).size;
        } catch (err) {
          return reject(err);
        }

        const stream = fs.createReadStream(path);
        stream.once('end', () => {
          resolve();
        });
        stream.once('error', err => {
          reject(err);
        });
        stream.pipe(writeStream, {
          end: false,
        });
        // TODO: remove non-null assertion
        totalSize += size!;
      });
    }

    const addString = (v: string) => {
      const buffer = Buffer.from(v);
      writeStream.write(buffer);
      totalSize += buffer.length;
    };

    // RFC 7578 quoted-string; strip CR/LF to block header injection.
    const escapeQuoted = (s: string) =>
      s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, '');

    for (const param of params) {
      const noName = !param.name;
      const noValue = !(param.value || param.fileName);

      if (noName && noValue) {
        continue;
      }

      addString(`--${DEFAULT_BOUNDARY}`);
      addString(lineBreak);

      if (param.type === 'file' && param.fileName) {
        const name = param.name || '';
        const fileName = param.fileName;
        const contentType = lookup(fileName) || 'application/octet-stream';
        addString(
          'Content-Disposition: form-data; ' +
            `name="${escapeQuoted(name)}"; ` +
            `filename="${escapeQuoted(path.basename(fileName))}"`,
        );
        addString(lineBreak);
        addString(`Content-Type: ${contentType}`);
        addString(lineBreak);
        addString(lineBreak);

        try {
          await addFile(fileName);
        } catch (err) {
          // it isn't sent, so not kept either
          writeStream.once('close', () => fs.rm(filePath, { force: true }, () => {}));
          writeStream.destroy();
          return reject(err);
        }
      } else {
        const name = param.name || '';
        const value = param.value || '';
        const contentType = param.multiline;
        addString(`Content-Disposition: form-data; name="${escapeQuoted(name)}"`);
        addString(lineBreak);

        if (typeof contentType === 'string') {
          addString(`Content-Type: ${contentType}`);
          addString(lineBreak);
        }

        addString(lineBreak);
        addString(value);
      }

      addString(lineBreak);
    }

    addString(`--${DEFAULT_BOUNDARY}--`);
    addString(lineBreak);
    writeStream.once('close', () => {
      resolve({
        boundary: DEFAULT_BOUNDARY,
        filePath,
        contentLength: totalSize,
      });
    });
    // We're done here. End the stream and tell FS to save/close the file.
    writeStream.end();
  });
}
