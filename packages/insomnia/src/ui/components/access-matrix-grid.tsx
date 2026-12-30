import { useVirtualizer } from '@tanstack/react-virtual';
import React, { type FC, type KeyboardEvent, useCallback, useEffect, useRef } from 'react';

import { type AccessExpectation, type CellState, expectationFor, type MatrixCell, type MatrixColumn, type MatrixRow, storedExpectation } from '../../common/access-matrix';
import { t } from '../../common/i18n';

// as many rows as are always drawn whole: past that, only the ones in sight are
const DRAWN_WHOLE = 60;
const ROW_HEIGHT = 44;
const PAGE = 10;

/** A place in the grid: row -1 is the heading, column -1 the requests' names */
export interface GridPlace {
  row: number;
  column: number;
}

export const expectationLabel = (expectation?: AccessExpectation) => expectation === 'allowed' ? t('Allowed') : expectation === 'refused' ? t('Refused') : t('Not set');
export const stateLabel = (state: CellState) => ({
  expected: t('As expected'),
  unexpected: t('Not as expected'),
  unclear: t('Unclear'),
  untested: t('Not tested'),
  unset: t('Not set'),
})[state];

const EXPECTATION_ICONS: Record<AccessExpectation, string> = { allowed: 'fa-check', refused: 'fa-ban' };
export const STATE_ICONS: Record<CellState, string> = {
  expected: 'fa-circle-check success',
  unexpected: 'fa-circle-exclamation danger',
  unclear: 'fa-circle-question warning',
  untested: 'fa-circle-minus faint',
  unset: 'fa-minus faint',
};

const outcomeLabel = ({ outcome }: MatrixCell) => outcome === 'allowed' ? t('allowed') : outcome === 'refused' ? t('refused') : '';

// "refused · 403": what came back, whatever was expected
export const cameBack = (cell: MatrixCell) => [outcomeLabel(cell), cell.statusCode].filter(Boolean).join(' · ');

interface Props {
  rows: MatrixRow[];
  columns: Pick<MatrixColumn, 'key' | 'name' | 'role'>[];
  // the finished run's cells by request id, in the columns' order
  results?: Map<string, MatrixCell[]>;
  selected: GridPlace;
  onSelect: (place: GridPlace) => void;
  // sets what's expected at the place selected: a cell, or a whole row or column
  onSet: (expectation?: AccessExpectation) => void;
  // Enter on a cell, or a double click
  onOpen: (place: GridPlace) => void;
  disabled?: boolean;
}

/** The requests against the users: what's expected of each, and what a run found */
export const AccessMatrixGrid: FC<Props> = ({ rows, columns, results, selected, onSelect, onSet, onOpen, disabled }) => {
  const scroller = useRef<HTMLDivElement>(null);
  const isWhole = rows.length <= DRAWN_WHOLE;
  const virtualizer = useVirtualizer({
    getScrollElement: () => scroller.current,
    count: rows.length,
    estimateSize: useCallback(() => ROW_HEIGHT, []),
    overscan: 10,
  });
  const drawn = virtualizer.getVirtualItems();
  const indexes = isWhole ? rows.map((_, index) => index) : drawn.map(({ index }) => index);
  const before = isWhole || !drawn.length ? 0 : drawn[0].start;
  const after = isWhole || !drawn.length ? 0 : virtualizer.getTotalSize() - drawn[drawn.length - 1].end;

  // The keys move the focus with the selection. A row that isn't drawn yet is
  // scrolled to first, and takes the focus once it is. (Which place, as the
  // render before the move may only get to its effect after it)
  const toFocus = useRef<GridPlace>();
  useEffect(() => {
    if (toFocus.current?.row !== selected.row || toFocus.current.column !== selected.column) {
      return;
    }
    const cell = scroller.current?.querySelector<HTMLElement>(`[data-place="${selected.row}:${selected.column}"]`);
    if (cell) {
      toFocus.current = undefined;
      cell.focus();
    }
  });

  const move = (place: GridPlace) => {
    const next = { row: Math.min(rows.length - 1, Math.max(-1, place.row)), column: Math.min(columns.length - 1, Math.max(-1, place.column)) };
    if (next.row === selected.row && next.column === selected.column) {
      return;
    }
    toFocus.current = next;
    if (!isWhole && next.row >= 0 && !indexes.includes(next.row)) {
      virtualizer.scrollToIndex(next.row);
    }
    onSelect(next);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { row, column } = selected;
    const isWholeGrid = event.ctrlKey || event.metaKey;
    const places: Record<string, GridPlace> = {
      ArrowUp: { row: row - 1, column },
      ArrowDown: { row: row + 1, column },
      ArrowLeft: { row, column: column - 1 },
      ArrowRight: { row, column: column + 1 },
      PageUp: { row: row - PAGE, column },
      PageDown: { row: row + PAGE, column },
      Home: { row: isWholeGrid ? -1 : row, column: -1 },
      End: { row: isWholeGrid ? rows.length - 1 : row, column: columns.length - 1 },
    };
    const sets: Record<string, AccessExpectation | undefined> = { a: 'allowed', r: 'refused', n: undefined, Delete: undefined, Backspace: undefined };
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (Object.hasOwn(places, key)) {
      event.preventDefault();
      move(places[key]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(selected);
    } else if (Object.hasOwn(sets, key) && !isWholeGrid && !event.altKey && !disabled) {
      event.preventDefault();
      onSet(sets[key]);
    }
  };

  // one place in the grid takes Tab, wherever the selection is (its row may not be drawn)
  const isSelectedDrawn = selected.row === -1 || indexes.includes(selected.row);
  const place = (row: number, column: number) => {
    const isSelected = selected.row === row && selected.column === column;
    return {
      'data-place': `${row}:${column}`,
      'aria-colindex': column + 2,
      'aria-selected': isSelected,
      'tabIndex': isSelected || (!isSelectedDrawn && row === -1 && column === -1) ? 0 : -1,
      'onClick': () => onSelect({ row, column }),
      'onDoubleClick': () => onOpen({ row, column }),
    };
  };
  const ring = (row: number, column: number) => selected.row === row && selected.column === column
    ? 'outline outline-2 -outline-offset-2 outline-[--color-surprise]'
    : 'outline-none';

  const template = { gridTemplateColumns: `minmax(min(16rem, 40vw), 2fr) repeat(${columns.length}, minmax(10rem, 1fr))` };
  return (
    <div
      ref={scroller}
      role="grid"
      aria-label={t('Who may make which request')}
      aria-rowcount={rows.length + 1}
      aria-colcount={columns.length + 1}
      data-testid="access-matrix-grid"
      className="overflow-auto max-h-[60vh] border border-solid border-[--hl-md] rounded txt-sm"
      // (clear of the heading and the names, which stay in sight)
      style={{ scrollPaddingTop: '3.5rem', scrollPaddingLeft: 'min(16rem, 40vw)' }}
      onKeyDown={onKeyDown}
    >
      {/* (not as wide as its longest URL: past the columns' least, text is cut) */}
      <div role="rowgroup" className="w-full" style={{ minWidth: `calc(min(16rem, 40vw) + ${columns.length} * 10rem)` }}>
        <div role="row" aria-rowindex={1} className="grid sticky top-0 z-20 bg-[--color-bg] border-b border-solid border-[--hl-md]" style={template}>
          <div role="columnheader" {...place(-1, -1)} className={`p-2 font-bold sticky left-0 z-10 bg-[--color-bg] cursor-pointer ${ring(-1, -1)}`}>{t('Request')}</div>
          {columns.map(({ key, name, role }, index) => (
            <div key={key} role="columnheader" {...place(-1, index)} title={role ? `${name} (${role})` : name} className={`p-2 border-l border-solid border-[--hl-sm] cursor-pointer min-w-0 ${ring(-1, index)}`}>
              <div className="font-bold truncate">{key ? name : t('Signed out')}</div>
              <div className="faint truncate">{role || t('no credentials')}</div>
            </div>
          ))}
        </div>
        {before ? <div role="presentation" style={{ height: before }} /> : null}
        {indexes.map((index, nth) => {
          const row = rows[index];
          const cells = results?.get(row.requestId);
          const path = row.folders.join(' / ');
          return (
            <div
              key={row.requestId}
              role="row"
              aria-rowindex={index + 2}
              data-index={index}
              ref={isWhole ? undefined : drawn[nth].measureElement}
              className="grid border-b border-solid border-[--hl-sm]"
              style={template}
            >
              <div role="rowheader" {...place(index, -1)} title={[...row.folders, `${row.name} (${row.method} ${row.url})`].join(' / ')} className={`p-2 sticky left-0 z-10 bg-[--color-bg] cursor-pointer min-w-0 ${ring(index, -1)}`}>
                <div className="truncate font-bold">
                  {row.name || row.url}
                  {row.restricted ? <i className="fa fa-user-shield warning margin-left-sm" title={t('Only some API users may call it')} aria-label={t('Only some API users may call it')} /> : null}
                </div>
                <div className="truncate faint">{path ? `${path} · ` : ''}{row.method} {row.url}</div>
              </div>
              {columns.map((column, at) => {
                const expectation = expectationFor(row, column.role);
                const isAssumed = expectation && !storedExpectation(row.access, column.role);
                const cell = cells?.[at];
                const expected = isAssumed ? t('{expectation}, as the request is marked', { expectation: expectationLabel(expectation) }) : expectationLabel(expectation);
                return (
                  <div
                    key={column.key}
                    role="gridcell"
                    {...place(index, at)}
                    data-state={cell?.state}
                    title={cell?.note || row.notSent || (isAssumed ? t('Refused when signed out, as the request is marked as only for some API users. Setting it here changes that.') : undefined)}
                    className={`p-2 border-l border-solid border-[--hl-sm] cursor-pointer min-w-0 ${ring(index, at)} ${cell?.state === 'unexpected' ? 'bg-[rgba(var(--color-danger-rgb),0.12)]' : ''}`}
                  >
                    {cell && !row.notSent ? (
                      <>
                        <div className="truncate">
                          <i className={`fa ${STATE_ICONS[cell.state]}`} aria-hidden />
                          {' '}
                          {cell.state === 'unset' ? cameBack(cell) : stateLabel(cell.state)}
                        </div>
                        <div className="truncate faint">
                          {cell.state === 'unset' ? t('nothing expected') : [cameBack(cell), expectation ? t('expected: {expectation}', { expectation: expectationLabel(expectation) }) : ''].filter(Boolean).join(', ')}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className={`truncate ${expectation && !row.notSent ? '' : 'faint'}`}>
                          {expectation ? <><i className={`fa ${EXPECTATION_ICONS[expectation]}`} aria-hidden />{' '}</> : null}
                          {expected}
                        </div>
                        {row.notSent ? <div className="truncate faint">{t('not sent')}</div> : null}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
        {after > 0 ? <div role="presentation" style={{ height: after }} /> : null}
      </div>
    </div>
  );
};
