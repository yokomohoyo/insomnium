import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render } from '@testing-library/react';
import fs from 'fs';
import os from 'os';
import path from 'path';
import React from 'react';

import { FileEditor } from '../file-editor';

const settle = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 50)));

describe('<FileEditor />', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'file-editor-'));
    (window as any).app = { getPath: () => os.homedir() };
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("shows a file's size", async () => {
    const file = path.join(dir, 'body.bin');
    fs.writeFileSync(file, '12345');
    const view = render(<FileEditor path={file} onChange={() => {}} />);
    await settle();
    view.getByText('(5 B)');
  });

  it.each(['\\\\nas\\share\\body.bin', '//nas/share/body.bin'])("doesn't look at %s, on another computer", async file => {
    const looks = [jest.spyOn(fs, 'statSync'), jest.spyOn(fs.promises, 'stat')];
    const view = render(<FileEditor path={file} onChange={() => {}} />);
    await settle();
    view.getByText('(on a network share)');
    looks.forEach(look => expect(look.mock.calls.filter(([asked]) => asked === file)).toEqual([]));
  });
});
