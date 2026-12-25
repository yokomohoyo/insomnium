import classnames from 'classnames';
import React, { type FC, Fragment, useRef } from 'react';
import styled from 'styled-components';

import { generateId } from '../../../common/misc';
import { useLatestList } from '../../hooks/use-latest-list';
import { PromptButton } from '../base/prompt-button';
import { type AutocompleteHandler, type Pair, Row, Spacer } from './row';

export const Toolbar = styled.div({
  boxSizing: 'content-box',
  position: 'sticky',
  top: 0,
  zIndex: 1,
  backgroundColor: 'var(--color-bg)',
  display: 'flex',
  flexDirection: 'row',
  borderBottom: '1px solid var(--hl-md)',
  height: 'var(--line-height-sm)',
  fontSize: 'var(--font-size-sm)',
  '& > button': {
    color: 'var(--hl)',
    padding: 'var(--padding-xs) var(--padding-xs)',
    height: '100%',
  },
});
// what an edit can change, whether or not its editor keeps the rest
const contentOf = (pairs: Pair[]) => JSON.stringify(pairs.map(pair =>
  [pair.name, pair.value, pair.description || '', !!pair.disabled, pair.type || '', pair.multiline || false, pair.fileName || '']));

const newPair = () => ({ id: generateId('pair'), name: '', value: '', description: '' });

interface Props {
  allowFile?: boolean;
  allowMultiline?: boolean;
  className?: string;
  descriptionPlaceholder?: string;
  handleGetAutocompleteNameConstants?: AutocompleteHandler;
  handleGetAutocompleteValueConstants?: AutocompleteHandler;
  isDisabled?: boolean;
  isWebSocketRequest?: boolean;
  namePlaceholder?: string;
  onChange: (c: {
    name: string;
    value: string;
    description?: string;
    disabled?: boolean;
  }[]) => void;
  pairs: Pair[];
  valuePlaceholder?: string;
  hideToolbar?: boolean;
  title?: string;
  isFieldInferred?: boolean;
  cantDelete?: boolean;
}

export const KeyValueEditor: FC<Props> = ({
  allowFile,
  allowMultiline,
  className,
  cantDelete,
  descriptionPlaceholder,
  handleGetAutocompleteNameConstants,
  handleGetAutocompleteValueConstants,
  isDisabled,
  isWebSocketRequest,
  namePlaceholder,
  onChange,
  pairs,
  valuePlaceholder,
  hideToolbar,
  title,
  isFieldInferred,
}) => {
  // We should make the pair.id property required and pass them in from the parent
  // (a row's id has to last: a new one mounts the row again, in the middle of typing in it)
  const givenIds = useRef<string[]>([]);
  const withIds = (list: Pair[]) => list.map((pair, i) => ({ ...pair, id: pair.id || (givenIds.current[i] ??= generateId('pair')) }));
  const [latest, change] = useLatestList(pairs, onChange, contentOf);
  const pairsWithIds = withIds(latest);
  const edit = (next: (pairs: Pair[]) => Pair[]) => change(list => next(withIds(list)));

  const readOnlyPairs = [
    { name: 'Connection', value: 'Upgrade' },
    { name: 'Upgrade', value: 'websocket' },
    { name: 'Sec-WebSocket-Key', value: '<calculated at runtime>' },
    { name: 'Sec-WebSocket-Version', value: '13' },
    { name: 'Sec-WebSocket-Extensions', value: 'permessage-deflate; client_max_window_bits' },
  ];

  const [showDescription, setShowDescription] = React.useState(false);

  return (
    <Fragment>

      {!hideToolbar && <Toolbar>
        <button
          className="btn btn--compact"
          onClick={() => edit(pairs => [...pairs, newPair()])}
        >
          Add
        </button>
        <PromptButton className="btn btn--compact" onClick={() => edit(() => [])}>
          Delete All
        </PromptButton>
        <button
          className="btn btn--compact"
          onClick={() => setShowDescription(!showDescription)}
        >
          Toggle Description
        </button>
      </Toolbar>}
      {title && <Toolbar> <button
        className="btn btn--compact"
      >{title} </button> </Toolbar>}
      <ul className={classnames('key-value-editor', 'wide', className)}>

        {pairsWithIds.length === 0 && (
          <Row
            key='empty-row'
            showDescription={showDescription}
            descriptionPlaceholder={descriptionPlaceholder}
            hideButtons
            readOnly
            onClick={() => edit(pairs => [...pairs, newPair()])}
            pair={{ name: '', value: '' }}
            onChange={() => { }}
            addPair={() => { }}
          />
        )}
        {isWebSocketRequest ? readOnlyPairs.map((pair, i) => (
          // eslint-disable-next-line react/no-array-index-key -- a fixed, read-only list
          <li key={i} className="key-value-editor__row-wrapper">
            <div className="key-value-editor__row">
              <div className="form-control form-control--underlined form-control--wide">
                <input
                  style={{ width: '100%' }}
                  aria-label="Name"
                  readOnly
                  defaultValue={pair.name}
                />
              </div>
              <div className="form-control form-control--underlined form-control--wide">
                <input
                  style={{ width: '100%' }}
                  aria-label="Value"
                  readOnly
                  defaultValue={pair.value}
                />
              </div>
              <Spacer />
              <Spacer />
            </div>
          </li>
        )) : null}
        {pairsWithIds.map(pair => (
          <Row
            key={pair.id}
            showDescription={showDescription}
            namePlaceholder={namePlaceholder}
            valuePlaceholder={valuePlaceholder}
            descriptionPlaceholder={descriptionPlaceholder}
            onChange={patch => edit(pairs => pairs.map(p => (p.id === pair.id ? { ...p, ...patch } : p)))}
            onDelete={cantDelete ? undefined : pair => edit(pairs => pairs.filter(p => p.id !== pair.id))}
            handleGetAutocompleteNameConstants={handleGetAutocompleteNameConstants}
            handleGetAutocompleteValueConstants={handleGetAutocompleteValueConstants}
            allowMultiline={allowMultiline}
            allowFile={allowFile}
            readOnly={isDisabled}
            readOnlyField={isFieldInferred}
            hideButtons={isDisabled}
            pair={pair}
            addPair={() => edit(pairs => [...pairs, newPair()])}
          />
        ))}
      </ul>
    </Fragment >
  );
};
