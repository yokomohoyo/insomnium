import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import React, { type ComponentProps } from 'react';

import { WebSocketRequestForm } from '../websocket-request-pane';

jest.mock('react-router-dom', () => ({
  ...(jest.requireActual('react-router-dom') as object),
  useParams: () => ({ organizationId: 'org_1', projectId: 'proj_1', workspaceId: 'wrk_1' }),
  useFetcher: () => ({ submit: jest.fn() }),
}));
let mockRenders = true;
jest.mock('../../../../utils/try-interpolate', () => ({
  tryToInterpolateRequestOrShowRenderErrorModal: async ({ payload }: { payload: string }) => mockRenders ? payload : undefined,
}));

// The editor, arriving only when the test says so, as the real one's chunk can
// arrive after the message is read
jest.mock('../../codemirror/code-editor', () => {
  const React = require('react');
  const Loaded = React.forwardRef(function Loaded({ defaultValue }: { defaultValue?: string }, ref: any) {
    const input = React.useRef(null);
    React.useImperativeHandle(ref, () => ({
      getValue: () => input.current.value,
      setValue: (value: string) => {
        input.current.value = value;
      },
    }));
    return <textarea aria-label="Message" ref={input} defaultValue={defaultValue} />;
  });
  return {
    CodeEditor: React.forwardRef(function CodeEditor(props: any, ref: any) {
      const [here, setHere] = React.useState(false);
      React.useEffect(() => {
        const arrive = () => setHere(true);
        window.addEventListener('editor-arrives', arrive);
        return () => window.removeEventListener('editor-arrives', arrive);
      }, []);
      return here ? <Loaded {...props} ref={ref} /> : null;
    }),
  };
});
const editorArrives = () => act(async () => {
  window.dispatchEvent(new Event('editor-arrives'));
});

jest.mock('../../../../models', () => ({
  ...(jest.requireActual('../../../../models') as object),
  webSocketPayload: {
    getByParentId: async () => ({ _id: 'ws-payload_1', value: 'the saved message' }),
    updateOrCreateByParentId: async () => {},
  },
  webSocketRequest: { getById: async () => mockRequest },
}));

const mockRequest = {
  _id: 'ws-req_1',
  savedMessages: [{ name: 'Greeting', value: 'hello' }],
} as unknown as ComponentProps<typeof WebSocketRequestForm>['request'];

describe('<WebSocketRequestForm /> when its editor loads after the message is read', () => {
  const send = jest.fn(async () => {});
  beforeEach(() => {
    send.mockClear();
    window.main = {
      ...window.main,
      webSocket: { readyState: { getCurrent: async () => true }, event: { send } },
    } as unknown as Window['main'];
  });

  const open = async () => {
    const form = render(<WebSocketRequestForm request={mockRequest} previewMode="application/json" environmentId="" workspaceId="wrk_1" />);
    await act(async () => {});
    return form;
  };

  it('sends and shows the message', async () => {
    const { container, queryByLabelText, getByLabelText } = await open();
    expect(queryByLabelText('Message')).toBeNull();

    await act(async () => {
      fireEvent.submit(container.querySelector('form')!);
    });
    await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ payload: 'the saved message' })));

    fireEvent.change(getByLabelText('Saved messages'), { target: { value: '0' } });
    await editorArrives();
    expect((getByLabelText('Message') as HTMLTextAreaElement).value).toBe('hello');
  });

  it("sends nothing when the message can't be rendered", async () => {
    mockRenders = false;
    const { container } = await open();
    await act(async () => {
      fireEvent.submit(container.querySelector('form')!);
    });
    await act(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(send).not.toHaveBeenCalled();
    mockRenders = true;
  });

  it('shows what was saved last', async () => {
    const { getByLabelText } = await open();
    await editorArrives();
    expect((getByLabelText('Message') as HTMLTextAreaElement).value).toBe('the saved message');
  });
});
