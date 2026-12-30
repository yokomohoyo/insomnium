import fs from 'fs';
import React, { type FC, useCallback, useEffect, useState } from 'react';

import { t } from '../../../../common/i18n';
import * as misc from '../../../../common/misc';
import { isNetworkPath } from '../../../../common/network-path';
import { FileInputButton } from '../../base/file-input-button';
import { PromptButton } from '../../base/prompt-button';

interface Props {
  onChange: (path: string) => void;
  path: string;
}

export const FileEditor: FC<Props> = ({ onChange, path }) => {
  const _handleResetFile = useCallback(() => {
    onChange('');
  }, [onChange]);

  const _handleChooseFile = useCallback((path: string) => {
    onChange(path);
  }, [onChange]);

  // Replace home path with ~/ to make the path shorter
  const homeDirectory = window.app.getPath('home');
  const pathDescription = path.replace(homeDirectory, '~');

  // (looking at a file on a share connects to that computer: only a send does)
  const isRemote = isNetworkPath(path);
  const [size, setSize] = useState('');
  useEffect(() => {
    let isCurrent = true;
    setSize('');
    if (path && !isRemote) {
      fs.promises.stat(path).then(({ size }) => isCurrent && setSize(misc.describeByteSize(size)), () => {});
    }
    return () => {
      isCurrent = false;
    };
  }, [path, isRemote]);
  const note = isRemote ? t('on a network share') : size;

  return (
    <div className="text-center">
      <div className="pad text-left">
        <label className="label--small">Selected File</label>
        {path ? <code className="block txt-sm">
          <span className="force-wrap selectable" title={path}>
            {pathDescription}
          </span>{' '}
          {note ? <span className="no-wrap">({note})</span> : null}
        </code> : <code className="super-faint block txt-sm">No file selected</code>}
      </div>
      <div>
        <PromptButton className="btn btn--super-compact" disabled={!path} onClick={_handleResetFile}>
          Reset File
        </PromptButton>
          &nbsp;&nbsp;
        <FileInputButton path={path} className="btn btn--clicky" onChange={_handleChooseFile} />
      </div>
    </div>
  );
};
