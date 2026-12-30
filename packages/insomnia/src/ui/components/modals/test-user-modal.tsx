import React, { type FC, useEffect, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';

import { countAccessRole, moveAccessRole } from '../../../common/access-matrix';
import { t } from '../../../common/i18n';
import { isSafeToRepeat } from '../../../common/security-tests';
import { listTestUsers, type TestUser, testUserOf } from '../../../common/test-users';
import * as models from '../../../models';
import type { Environment } from '../../../models/environment';
import { isEventStreamRequest } from '../../../models/request';
import { listRunnableRequests, type RunnableRequest } from '../../../network/runner';
import { signInTestUser, type TestExchange } from '../../../network/test-send';
import { Modal, type ModalHandle } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { TestHostsField, useTestHosts } from '../test-hosts-field';

interface Props {
  environment: Environment;
  workspaceId: string;
  onHide: () => void;
}

// roles that would read as the same one in a list of them
const sameLooking = (role: string) => role.trim().replace(/\s+/g, ' ').toLowerCase();

const RequestPicker: FC<{ label: string; title: string; none: string; value: string; requests: RunnableRequest[]; onChange: (id: string) => void }> = ({ label, title, none, value, requests, onChange }) => (
  <label className="contents" title={title}>
    <span>{label}</span>
    <select className="input-box m-0 w-full" value={value} onChange={event => onChange(event.currentTarget.value)}>
      <option value="">{none}</option>
      {value && !requests.some(({ request }) => request._id === value) ? <option value={value}>{t('(a request that was deleted)')}</option> : null}
      {requests.map(({ request, folders }) => (
        <option key={request._id} value={request._id}>{`${request.method} ${[...folders, request.name || request.url].join(' / ')}`}</option>
      ))}
    </select>
  </label>
);

// Before a sign-in: what's sent, and where to
const SignIn: FC<{ environment: Environment; workspaceId: string; request: RunnableRequest['request'] }> = ({ environment, workspaceId, request }) => {
  const hosts = useTestHosts({ workspaceId, requestIds: [request._id], environmentIds: [environment._id] });
  const [controller, setController] = useState<AbortController>();
  const [answer, setAnswer] = useState<TestExchange & { cookies: number }>();
  useEffect(() => () => controller?.abort(), [controller]);

  const signIn = async () => {
    const started = new AbortController();
    setController(started);
    setAnswer(undefined);
    let got: TestExchange;
    try {
      const { checkUrl } = await hosts.start();
      got = await signInTestUser(environment._id, { checkUrl, signal: started.signal });
    } catch (err) {
      got = { statusCode: 0, headers: [], body: '', url: '', method: '', credentials: [], removed: [], error: err instanceof Error ? err.message : String(err) };
    }
    const jar = await models.cookieJar.getForSending(workspaceId, environment._id);
    if (!started.signal.aborted) {
      setAnswer({ ...got, cookies: jar.cookies.length });
      setController(undefined);
    }
  };

  return (
    <section aria-label={t('Sign in')} className="mt-5">
      <hr />
      <p className="txt-sm mb-4">
        {t('Signing in deletes the cookies {name} has, and sends this request, with its scripts:', { name: environment.name })}
        {' '}
        <code className="force-wrap" data-testid="sign-in-request">{request.method} {request.url}</code>
      </p>
      <TestHostsField {...hosts.field} disabled={!!controller} />
      <div className="flex items-center gap-3 mt-4">
        <button type="button" className="btn btn--clicky" disabled={!hosts.ready || !!controller} onClick={signIn}>
          {controller ? <><i className="fa fa-spinner fa-spin" aria-hidden /> {t('Signing In…')}</> : t('Sign In')}
        </button>
        <span role="status" className={`txt-sm ${answer && (answer.error || answer.statusCode >= 400) ? 'danger' : ''}`}>
          {answer
            ? answer.error
              ? t('Not signed in: {error}', { error: answer.error })
              : t('It answered {status}. {name} now has {count, plural, one {# cookie} other {# cookies}}.', { status: answer.statusCode, name: environment.name, count: answer.cookies })
            : ''}
        </span>
      </div>
    </section>
  );
};

/**
 * Marks an environment as a test user, or changes or takes off its mark
 * (common/test-users.ts), and signs it in.
 */
export const TestUserModal: FC<Props> = ({ environment, workspaceId, onHide }) => {
  const modalRef = useRef<ModalHandle>(null);
  // (as stored, once it's changed here)
  const [user, setUser] = useState(() => testUserOf(environment));
  const [role, setRole] = useState(user?.role || '');
  const [signInRequestId, setSignInRequestId] = useState(user?.signInRequestId || '');
  const [checkRequestId, setCheckRequestId] = useState(user?.checkRequestId || '');
  const [requests, setRequests] = useState<RunnableRequest[]>([]);
  const [error, setError] = useState('');
  // what's asked before cookies are deleted; count: the requests with an
  // expectation for the role it had, when no other user has that role
  const [asking, setAsking] = useState<{ what: 'role' | 'unmark'; count: number }>();
  const [isMoving, setIsMoving] = useState(true);

  useEffect(() => {
    modalRef.current?.show();
  }, []);
  useEffect(() => {
    let current = true;
    listRunnableRequests(workspaceId).then(found => current && setRequests(found));
    return () => {
      current = false;
    };
  }, [workspaceId]);

  const others = async () => (await listTestUsers(workspaceId)).filter(({ _id }) => _id !== environment._id);
  const store = async (testUser: TestUser | null) => {
    const stored = await models.environment.getById(environment._id);
    if (!stored) {
      setError(t('This environment was deleted.'));
      return false;
    }
    await models.environment.update(stored, { testUser: testUser as TestUser | undefined });
    setUser(testUser);
    setAsking(undefined);
    setError('');
    return true;
  };
  const drafted: TestUser = { role: role.trim(), ...(signInRequestId ? { signInRequestId } : {}), ...(checkRequestId ? { checkRequestId } : {}) };
  const isChanged = JSON.stringify(drafted) !== JSON.stringify(user);

  const ask = async (what: 'role' | 'unmark') => {
    const isShared = (await others()).some(other => testUserOf(other)?.role === user?.role);
    setIsMoving(true);
    setAsking({ what, count: user && !isShared ? await countAccessRole(workspaceId, user.role) : 0 });
  };
  const save = async () => {
    setError('');
    const alike = (await others()).find(other => {
      const theirs = testUserOf(other)?.role || '';
      return theirs !== drafted.role && sameLooking(theirs) === sameLooking(drafted.role);
    });
    if (alike) {
      setError(t('{environment} has the role {role}, which looks the same: write it the same way, or choose another name.', { environment: alike.name, role: testUserOf(alike)?.role || '' }));
      return;
    }
    if (user && user.role !== drafted.role) {
      await ask('role');
      return;
    }
    await store(drafted);
  };
  const confirm = async () => {
    const from = user?.role;
    if (asking?.what === 'unmark') {
      if (await store(null)) {
        setRole('');
        setSignInRequestId('');
        setCheckRequestId('');
      }
    } else if (await store(drafted) && from && asking?.count && isMoving) {
      await moveAccessRole(workspaceId, from, drafted.role);
    }
  };

  const signInRequest = user && !isChanged && requests.find(({ request }) => request._id === user.signInRequestId)?.request;
  return (
    <OverlayContainer onClick={e => e.stopPropagation()}>
      <Modal ref={modalRef} onHide={onHide}>
        <ModalHeader>{t('Test User: {name}', { name: environment.name })}</ModalHeader>
        <ModalBody className="wide pad">
          <p className="faint txt-sm mt-0 mb-4">
            {t("A test user has cookies and OAuth 2 tokens of its own, so requests can be sent as one user and then another. Its values, such as the user's name and password, are this environment's variables.")}
          </p>
          <fieldset disabled={!!asking} className="border-0 p-0 m-0 min-w-0 grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-3 gap-y-3 txt-sm">
            <label className="contents" title={t('What the user is to the API. The access matrix has what each role may do.')}>
              <span>{t('Role:')}</span>
              <input type="text" className="input-box m-0 w-full" placeholder={t('Admin, Customer…')} value={role} onChange={event => setRole(event.currentTarget.value)} />
            </label>
            <RequestPicker
              label={t('Sign-in request:')}
              title={t('The request that signs the user in')}
              none={t('None: I sign in by hand')}
              value={signInRequestId}
              requests={requests}
              onChange={setSignInRequestId}
            />
            <RequestPicker
              label={t('Check request:')}
              title={t('A GET or HEAD that only works when signed in, sent to see that the user is')}
              none={t('None')}
              value={checkRequestId}
              requests={requests.filter(({ request }) => isSafeToRepeat(request.method) && !isEventStreamRequest(request))}
              onChange={setCheckRequestId}
            />
          </fieldset>
          <p className="faint txt-sm my-4">
            {t('A sign-in script that saves a token to the environment stores it with the collection, so it goes along in exports, Git and folder sync, unless its variable is secret.')}
          </p>
          {error ? <p role="alert" className="notice error txt-sm">{error}</p> : null}
          {asking ? (
            <div role="alert" className="notice warning txt-sm text-left" data-testid="test-user-question">
              <p className="no-margin-top">
                {asking.what === 'unmark'
                  ? t("This deletes the user's cookies, and its OAuth 2 tokens aren't used again. The environment stays, and sends with the collection's cookies.")
                  : t("Another role is another user: this deletes the user's cookies, and its OAuth 2 tokens aren't used again.")}
              </p>
              {asking.count && asking.what === 'unmark' ? (
                <p>{t('{count, plural, one {# request keeps its expectation} other {# requests keep their expectations}} for {role}, a role no test user will have.', { count: asking.count, role: user?.role || '' })}</p>
              ) : null}
              {asking.count && asking.what === 'role' ? (
                <label className="flex items-center gap-3 mb-3 cursor-pointer">
                  <input type="checkbox" className="m-0 flex-shrink-0" checked={isMoving} onChange={event => setIsMoving(event.currentTarget.checked)} />
                  <span>{t("Move {count, plural, one {# request's expectation} other {# requests' expectations}} from {from} to {to}", { count: asking.count, from: user?.role || '', to: drafted.role })}</span>
                </label>
              ) : null}
              <div className="flex gap-3">
                <button type="button" className="btn btn--clicky" onClick={confirm}>{asking.what === 'unmark' ? t('Unmark and Delete Cookies') : t('Change the Role')}</button>
                <button type="button" className="btn btn--clicky" onClick={() => setAsking(undefined)}>{t('Cancel')}</button>
              </div>
            </div>
          ) : (
            <div className="flex gap-3">
              <button type="button" className="btn btn--clicky" disabled={!drafted.role || !isChanged} onClick={save}>{user ? t('Save') : t('Mark as Test User')}</button>
              {user ? <button type="button" className="btn btn--clicky" onClick={() => ask('unmark')}>{t('No Longer a Test User')}</button> : null}
            </div>
          )}
          {signInRequest && !asking ? <SignIn environment={environment} workspaceId={workspaceId} request={signInRequest} /> : null}
        </ModalBody>
        <ModalFooter>
          <button className="btn" onClick={() => modalRef.current?.hide()}>{t('Done')}</button>
        </ModalFooter>
      </Modal>
    </OverlayContainer>
  );
};
