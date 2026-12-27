import type { AvailableTarget, ClientInfo, TargetId } from 'httpsnippet';
import React, { forwardRef, useCallback, useImperativeHandle, useRef, useState } from 'react';

import { exportHarRequest } from '../../../common/har';
import type { Request } from '../../../models/request';
import { CopyButton } from '../base/copy-button';
import { Dropdown, DropdownButton, DropdownItem, ItemContent } from '../base/dropdown';
import { Link } from '../base/link';
import { Modal, type ModalHandle, type ModalProps } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { CodeEditor, type CodeEditorHandle } from '../codemirror/code-editor';

const defaultTarget = '{"key":"shell","title":"Shell","extname":".sh","default":"curl","clients":[{"key":"curl","title":"cURL","link":"http://curl.haxx.se/","description":"cURL is a command line tool and library for transferring data with URL syntax"},{"key":"httpie","title":"HTTPie","link":"http://httpie.org/","description":"a CLI, cURL-like tool for humans"},{"key":"wget","title":"Wget","link":"https://www.gnu.org/software/wget/","description":"a free software package for retrieving files using HTTP, HTTPS"}]}';

const defaultClient = '{"key":"curl","title":"cURL","link":"http://curl.haxx.se/","description":"cURL is a command line tool and library for transferring data with URL syntax"}';

const MODE_MAP: Record<string, string> = {
  c: 'clike',
  java: 'clike',
  csharp: 'clike',
  node: 'javascript',
  objc: 'clike',
  ocaml: 'mllike',
};
const TO_ADD_CONTENT_LENGTH: Record<string, string[]> = {
  node: ['native'],
};

type Props = ModalProps & {
  environmentId: string;
};
interface GenerateCodeModalOptions {
  request?: Request;
}
interface State {
  cmd: string;
  request?: Request;
  target?: AvailableTarget;
  client?: ClientInfo;
  targets: AvailableTarget[];
  // why there's no code
  error: string;
}
interface GenerateCodeModalHandle {
  show: (options: GenerateCodeModalOptions) => void;
  hide: () => void;
}
export const GenerateCodeModal = forwardRef<GenerateCodeModalHandle, Props>((props, ref) => {
  const modalRef = useRef<ModalHandle>(null);
  const editorRef = useRef<CodeEditorHandle>(null);

  let storedTarget: AvailableTarget | undefined;
  let storedClient: ClientInfo | undefined;
  try {
    storedTarget = JSON.parse(window.localStorage.getItem('insomnia::generateCode::target') || defaultTarget) as AvailableTarget;
  } catch (error) {}

  try {
    storedClient = JSON.parse(window.localStorage.getItem('insomnia::generateCode::client') || defaultClient) as ClientInfo;
  } catch (error) {}
  const [state, setState] = useState<State>({
    cmd: '',
    error: '',
    request: undefined,
    target: storedTarget,
    client: storedClient,
    targets: [],
  });

  // the last asked for, which is the one to show
  const latest = useRef(0);
  const generateCode = useCallback(async (request: Request, target?: AvailableTarget, client?: ClientInfo) => {
    const asked = ++latest.current;
    const show = (patch: Partial<State>) => {
      if (asked === latest.current) {
        setState(state => ({ ...state, request, cmd: '', error: '', ...patch }));
      }
    };
    try {
      await generate(request, show, target, client);
    } catch (err) {
      // not another request's code, which is what was there
      show({ error: err instanceof Error ? err.message : String(err) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- generate depends on the environment alone
  }, [props.environmentId]);
  const generate = async (request: Request, show: (patch: Partial<State>) => void, target?: AvailableTarget, client?: ClientInfo) => {
    const { HTTPSnippet, availableTargets } = await import('httpsnippet');

    const targets = availableTargets();
    const targetOrFallback = target || targets.find(t => t.key === 'shell') as AvailableTarget;
    const clientOrFallback = client || targetOrFallback.clients.find(t => t.key === 'curl') as ClientInfo;
    // Some clients need a content-length for the request to succeed
    const addContentLength = Boolean((TO_ADD_CONTENT_LENGTH[targetOrFallback.key] || []).find(c => c === clientOrFallback.key));
    const har = await exportHarRequest(request._id, props.environmentId, addContentLength);
    if (!har) {
      throw new Error('The request could not be read');
    }
    const snippet = new HTTPSnippet(har as any);
    const result = snippet.convert(targetOrFallback.key as TargetId, clientOrFallback.key);
    const cmd = Array.isArray(result) ? result.join('\n') : (result || '');

    show({
      cmd,
      client:clientOrFallback,
      target:targetOrFallback,
      targets,
    });
    // Save client/target for next time
    window.localStorage.setItem('insomnia::generateCode::client', JSON.stringify(clientOrFallback));
    window.localStorage.setItem('insomnia::generateCode::target', JSON.stringify(targetOrFallback));
  };

  useImperativeHandle(ref, () => ({
    hide: () => {
      modalRef.current?.hide();
    },
    show: options => {
      if (!options.request) {
        return;
      }
      generateCode(options.request, state.target, state.client);
      modalRef.current?.show();
    },
  }), [generateCode, state]);

  const { cmd, target, targets, client, request } = state;
  // NOTE: Just some extra precautions in case the target is messed up
  let clients: ClientInfo[] = [];
  if (target && Array.isArray(target.clients)) {
    clients = target.clients;
  }
  return (
    <Modal ref={modalRef} tall {...props}>
      <ModalHeader>Show CURL code, etc</ModalHeader>
      <ModalBody
        noScroll
        style={{
          display: 'grid',
          gridTemplateColumns: 'minmax(0, 1fr)',
          gridTemplateRows: 'auto minmax(0, 1fr)',
        }}
      >
        <div className="pad">
          <Dropdown
            aria-label='Select a target'
            triggerButton={
              <DropdownButton className="btn btn--clicky">
                {target ? target.title : 'n/a'}
                <i className="fa fa-caret-down" />
              </DropdownButton>
            }
          >
            {targets.map(target => (
              <DropdownItem
                key={target.key}
                aria-label={target.title}
              >
                <ItemContent
                  label={target.title}
                  onClick={() => {
                    const client = target.clients.find(c => c.key === target.default);
                    if (request && client) {
                      generateCode(request, target, client);
                    }
                  }}
                />
              </DropdownItem>
            ))}
          </Dropdown>
          &nbsp;&nbsp;
          <Dropdown
            aria-label='Select a client'
            triggerButton={
              <DropdownButton className="btn btn--clicky">
                {client ? client.title : 'n/a'}
                <i className="fa fa-caret-down" />
              </DropdownButton>
            }
          >
            {clients.map(client => (
              <DropdownItem
                key={client.key}
                aria-label={client.title}
              >
                <ItemContent
                  label={client.title}
                  onClick={() => request && generateCode(request, state.target, client)}
                />
              </DropdownItem>
            ))}
          </Dropdown>
          &nbsp;&nbsp;
          <CopyButton content={cmd} className="pull-right" />
        </div>
        {target && <CodeEditor
          id="generate-code-modal-content"
          placeholder="Generating code snippet..."
          className="border-top"
          key={Date.now()}
          mode={MODE_MAP[target.key] || target.key}
          ref={editorRef}
          defaultValue={cmd}
        />}
        {state.error && <p className="notice error margin selectable">{state.error}</p>}
      </ModalBody>
      <ModalFooter>
        <div className="margin-left italic txt-sm">
          * Code snippets generated by&nbsp;
          <Link href="https://github.com/Kong/httpsnippet">httpsnippet</Link>
        </div>
        <button className="btn" onClick={() => modalRef.current?.hide()}>
          Done
        </button>
      </ModalFooter>
    </Modal>
  );
});
GenerateCodeModal.displayName = 'GenerateCodeModal';
