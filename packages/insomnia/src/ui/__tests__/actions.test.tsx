import { describe, expect, it } from '@jest/globals';
import { act, render } from '@testing-library/react';
import React from 'react';

import { type Action, findActions, publishActions, publishedActions, useActions, usePublishedActions } from '../actions';

const action = (label: string, rest: Partial<Action> = {}): Action => ({ id: label, label, icon: 'code', group: 'collection', run: () => {}, ...rest });
const labels = (actions: Action[]) => actions.map(({ label }) => label);

describe('the published actions', () => {
  it("are a component's for as long as it's mounted, in the groups' order", () => {
    const Owner = ({ owner, owned }: { owner: string; owned: Action[] }) => {
      useActions(owner, owned);
      return null;
    };
    const List = () => <p>{labels(usePublishedActions()).join()}</p>;
    const app = <Owner key="app" owner="app" owned={[action('Decoder', { group: 'app' }), action('Flows', { group: 'view' })]} />;
    const page = (label: string) => <Owner key="page" owner="page" owned={[action(label, { group: 'page' })]} />;

    const { container, rerender, unmount } = render(<><List />{app}{page('Cookies')}</>);
    expect(container.textContent).toBe('Cookies,Flows,Decoder');
    rerender(<><List />{app}{page('Generate Code')}</>);
    expect(container.textContent).toBe('Generate Code,Flows,Decoder');
    rerender(<><List />{app}</>);
    expect(container.textContent).toBe('Flows,Decoder');
    unmount();
    expect(publishedActions()).toEqual([]);
  });

  it('do what they did at the last render', () => {
    let ran = 0;
    const Owner = ({ value }: { value: number }) => {
      useActions('owner', [action('Set', { run: () => {
 ran = value;
} })]);
      return null;
    };
    const { rerender } = render(<Owner value={1} />);
    rerender(<Owner value={2} />);
    publishedActions()[0].run();
    expect(ran).toBe(2);
    act(() => publishActions('owner', []));
  });
});

describe('findActions', () => {
  const actions = [action('Run Collection', { words: 'load test' }), action('Mock Server'), action('Security Checks'), action('Collection Settings'), action('Test', { group: 'view' }), action('Preferences', { words: 'Settings', group: 'app' })];
  const find = (filter: string, requests: string[][] = []) => {
    const { found, first } = findActions(filter, actions, requests);
    return { found: labels(found), first };
  };

  it('has them all, last, with nothing typed', () => {
    expect(find('')).toEqual({ found: labels(actions), first: false });
    expect(find('  ')).toEqual({ found: labels(actions), first: false });
  });

  it('puts first those whose words start with every word typed', () => {
    expect(find('mock')).toEqual({ found: ['Mock Server'], first: true });
    expect(find('serv MO')).toEqual({ found: ['Mock Server'], first: true });
    // part of a word, or one word of two, isn't its name
    expect(find('erver')).toEqual({ found: ['Mock Server'], first: false });
    expect(find('mock pets').first).toBe(false);
  });

  it('finds one by its other words', () => {
    expect(find('load test')).toEqual({ found: ['Run Collection'], first: true });
    expect(find('settings').found.sort()).toEqual(['Collection Settings', 'Preferences']);
    expect(find('test').found[0]).toBe('Test');
  });

  it('finds words inside others, after the ones that start with them', () => {
    const names = (filter: string, ...all: string[]) => labels(findActions(filter, all.map(label => action(label)), []).found);
    expect(names('集合', '运行集合', '导入', '集合设置')).toEqual(['集合设置', '运行集合']);
    expect(names('einstellungen', 'Sammlungseinstellungen', 'Einstellungen', 'Entwicklungseinheiten stellen lungern')).toEqual(['Einstellungen', 'Sammlungseinstellungen']);
    // only the start of a word puts them above the requests
    expect(findActions('集合', [action('运行集合')], []).first).toBe(false);
  });

  it('takes no notice of accents, on either side', () => {
    const labelled = [action('Dupliquer la requête'), action('Configurações da coleção')];
    expect(findActions('requete', labelled, [])).toEqual({ found: [labelled[0]], first: true });
    expect(findActions('coleção', labelled, [])).toEqual({ found: [labelled[1]], first: true });
    expect(findActions('colecao', labelled, [['Coleção', '', '']]).first).toBe(false);
    expect(findActions('dúpliquer', labelled, []).found).toEqual([labelled[0]]);
  });

  it('puts them after a request with all the words in its name, folder or URL', () => {
    expect(find('mock', [['get mocked pet', '', '/pets']]).first).toBe(false);
    expect(find('mock', [['pets', 'Mocks', '/pets']]).first).toBe(false);
    expect(find('mock', [['pets', '', 'http://mock.example/pets']]).first).toBe(false);
    expect(find('mock server', [['mock', 'server', '']]).first).toBe(false);
    // the words are in two requests, not in one
    expect(find('mock server', [['mock', '', ''], ['server', '', '']]).first).toBe(true);
  });

  it('puts them before a request that has only the letters, scattered', () => {
    expect(find('mock', [['my orders check', '', '/m/o/c/k']])).toEqual({ found: ['Mock Server'], first: true });
  });
});
