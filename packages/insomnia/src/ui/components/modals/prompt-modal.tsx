import classnames from 'classnames';
import React, { forwardRef, type ReactNode, useCallback, useImperativeHandle, useRef, useState } from 'react';

import { t } from '../../../common/i18n';
import { Modal, type ModalHandle, type ModalProps } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { PromptButton } from '../base/prompt-button';
interface State {
  title: string;
  hints?: string[];
  defaultValue?: string | null;
  submitName?: string | null;
  selectText?: boolean | null;
  upperCase?: boolean | null;
  validate?: ((arg0: string) => string) | null;
  hint?: string | null;
  label?: string | null;
  placeholder?: string | null;
  inputType?: string | null;
  onComplete?: (arg0: string) => Promise<void> | void;
  onHide?: () => void;
  onDeleteHint?: ((arg0?: string) => void) | null;
  loading: boolean;
}
export interface PromptModalOptions {
  title: string;
  defaultValue?: string;
  submitName?: string;
  selectText?: boolean;
  upperCase?: boolean;
  hint?: string;
  inputType?: string;
  placeholder?: string;
  validate?: (arg0: string) => string;
  label?: string;
  hints?: string[];
  onComplete?: (arg0: string) => Promise<void> | void;
  onHide?: () => void;
  onDeleteHint?: (arg0?: string) => void;
}
export interface PromptModalHandle {
  show: (options: PromptModalOptions) => void;
  hide: () => void;
}
export const PromptModal = forwardRef<PromptModalHandle, ModalProps>((_, ref) => {
  const modalRef = useRef<ModalHandle>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // one prompt at a time: those asked for while one is open wait their turn
  const open = useRef(false);
  const current = useRef<PromptModalOptions>();
  const waiting = useRef<PromptModalOptions[]>([]);
  const [asked, setAsked] = useState(0);

  const [state, setState] = useState<State>({
    title: t('Not Set'),
    hints: [],
    defaultValue: '',
    submitName: '',
    selectText: false,
    upperCase: false,
    validate: null,
    hint: '',
    label: '',
    placeholder: '',
    inputType: '',
    onComplete: undefined,
    onDeleteHint: undefined,
    onHide: undefined,
    loading: false,
  });

  const ask = useCallback((options: PromptModalOptions) => {
    open.current = true;
    current.current = options;
    setState({
      ...options,
      loading: false,
    });
    setAsked(asked => asked + 1);
    modalRef.current?.show();
  }, []);

  const handleHide = () => {
    if (!open.current) {
      return;
    }
    // (one it asks for waits behind those already waiting)
    // (the one asked, which may not be rendered yet)
    current.current?.onHide?.();
    open.current = false;
    const next = waiting.current.shift();
    if (next) {
      ask(next);
    }
  };

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement | HTMLButtonElement>) => {
    event.preventDefault();
    if (inputRef.current) {
      // the button does what Enter does
      if (!inputRef.current.reportValidity()) {
        return;
      }
      const result = inputRef.current.type === 'checkbox' ? inputRef.current.checked.toString() : inputRef.current.value;
      // a name, which every text prompt asks for, can't be blank
      if (inputRef.current.type === 'text' && !result.trim()) {
        inputRef.current.setCustomValidity(t('Enter a name'));
        inputRef.current.reportValidity();
        return;
      }
      if (result) {
        state.onComplete?.(state.upperCase ? result?.toUpperCase() : result);
      }
      modalRef.current?.hide();
    }
  };
  useImperativeHandle(ref, () => ({
    hide: () => {
      modalRef.current?.hide();
    },
    show: options => {
      if (open.current) {
        waiting.current.push(options);
      } else {
        ask(options);
      }
    },
  }), [ask]);

  const {
    submitName,
    title,
    hint,
    inputType,
    placeholder,
    label,
    upperCase,
    hints,
  } = state;
  const input = (
    <input
      // (a new one for each prompt, with its default)
      key={asked}
      ref={inputRef}
      onChange={event => {
        event.target.setCustomValidity(state.validate ? state.validate(event.target.value) : '');
      }}
      autoFocus
      // a default such as "My Folder" is selected, so typing replaces it
      onFocus={event => state.selectText && event.currentTarget.select()}
      defaultValue={state.defaultValue || ''}
      id="prompt-input"
      type={inputType === 'decimal' ? 'number' : inputType || 'text'}
      step={inputType === 'decimal' ? '0.1' : undefined}
      min={inputType === 'decimal' ? '0.5' : undefined}
      style={{
        textTransform: upperCase ? 'uppercase' : 'none',
      }}
      placeholder={placeholder || ''}
    />
  );
  let sanitizedHints: ReactNode[] = [];

  if (Array.isArray(hints)) {
    sanitizedHints = hints.slice(0, 15).map(hint =>
      (<div key={hint} className="btn btn--outlined btn--super-duper-compact margin-right-sm margin-top-sm inline-block">
        <button
          className="tall"
          onClick={() => {
            if (hint) {
              state.onComplete?.(state.upperCase ? hint?.toUpperCase() : hint);
            }
            modalRef.current?.hide();
          }}
        >
          {hint}
        </button>
        <PromptButton
          confirmMessage=""
          title={t('Delete')}
          className="tall space-left icon"
          onClick={() => {
            state.onDeleteHint?.(hint);
            const hints = state.hints?.filter(h => h !== hint);
            setState(state => ({
              ...state,
              hints,
            }));
          }}
        >
          <i className="fa fa-close faint" />
        </PromptButton>
      </div>));
  }

  let field = input;

  if (label) {
    const labelClasses = classnames({
      'inline-block': inputType === 'checkbox',
    });
    field = (
      <label htmlFor="prompt-input" className={labelClasses}>
        {label} {input}
      </label>
    );
  }

  const divClassnames = classnames('form-control form-control--wide', {
    'form-control--outlined': inputType !== 'checkbox',
  });
  return (
    <Modal
      ref={modalRef}
      onHide={handleHide}
    >
      <ModalHeader>{title}</ModalHeader>
      <ModalBody className="wide">
        <form onSubmit={handleSubmit} className="wide pad">
          <div className={divClassnames}>{field}</div>
          {sanitizedHints}
        </form>
      </ModalBody>
      <ModalFooter>
        <div className="margin-left faint italic txt-sm">{hint ? `* ${hint}` : ''}</div>
        <button className="btn" onClick={handleSubmit}>
          {submitName || t('Submit')}
        </button>
      </ModalFooter>
    </Modal>
  );
});

PromptModal.displayName = 'PromptModal';
