import React, { useEffect, useMemo, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';
import { useRevalidator, useRouteLoaderData } from 'react-router-dom';

import { t } from '../../../common/i18n';
import { fuzzyMatch } from '../../../common/misc';
import { testUserOf } from '../../../common/test-users';
import * as models from '../../../models';
import type { Cookie, CookieJar } from '../../../models/cookie-jar';
import { changeCookies, sameCookie } from '../../../network/set-cookie-util';
import { useNunjucks } from '../../context/nunjucks/use-nunjucks';
import type { WorkspaceLoaderData } from '../../routes/workspace';
import { Modal, type ModalHandle, type ModalProps } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { CookieList } from '../cookie-list';

export const CookiesModal = ({ onHide }: ModalProps) => {
  const modalRef = useRef<ModalHandle>(null);
  const { handleRender } = useNunjucks();
  const [filter, setFilter] = useState<string>('');
  // those the filter finds, by what's in them once rendered; null without one
  const [found, setFound] = useState<Cookie[] | null>(null);
  const { activeCookieJar, activeEnvironment } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  // the jar it opened with, all the while: another environment may become the
  // active one meanwhile, and its cookies mustn't be the ones deleted
  const [opened] = useState({
    jar: activeCookieJar,
    user: activeCookieJar && activeCookieJar.parentId === activeEnvironment?._id ? activeEnvironment : null,
  });
  const [jar, setJar] = useState<CookieJar | null>(opened.jar);
  const { revalidate } = useRevalidator();
  useEffect(() => {
    modalRef.current?.show();
  }, []);

  const jarId = opened.jar?._id;
  // (the loader's is read again when any cookie changes)
  useEffect(() => {
    let current = true;
    if (jarId) {
      models.cookieJar.getById(jarId).then(stored => current && setJar(stored || null));
    }
    return () => {
      current = false;
    };
  }, [jarId, activeCookieJar]);
  const cookies = useMemo(() => jar?.cookies || [], [jar]);
  // in the jar as it's stored now: a response may have set others since
  const change = async (update: (cookies: Cookie[]) => Cookie[]) => {
    if (jarId) {
      await changeCookies(jarId, update);
      setJar(await models.cookieJar.getById(jarId) || null);
      revalidate();
    }
  };
  useEffect(() => {
    let current = true;
    const find = async () => {
      if (!filter) {
        setFound(null);
        return;
      }
      const matching: Cookie[] = [];
      for (const cookie of cookies) {
        const rendered = await handleRender(cookie).catch(() => cookie);
        if (fuzzyMatch(filter, JSON.stringify(rendered), { splitSpace: true })) {
          matching.push(cookie);
        }
      }
      if (current) {
        setFound(matching);
      }
    };
    find();
    return () => {
      current = false;
    };
  }, [cookies, filter, handleRender]);
  const shown = found || cookies;
  return (
    <OverlayContainer>
      <Modal ref={modalRef} wide tall onHide={onHide}>
        <ModalHeader>Manage Cookies</ModalHeader>
        <ModalBody noScroll>
          {jarId && !jar ? (
            <p className="pad faint">{t('These cookies were deleted with their test user.')}</p>
          ) : null}
          {jar && (
            <div className="cookie-list">
              <div className="pad">
                {opened.user ? (
                  <p className="no-margin-top" data-testid="cookie-jar-owner">
                    {t('The cookies of {name}, a test user ({role}). Requests sent with any environment that isn\'t a test user have the collection\'s.', { name: opened.user.name, role: testUserOf(opened.user)?.role || '' })}
                  </p>
                ) : null}
                <div className="form-control form-control--outlined">
                  <label>
                    Filter Cookies
                    <input
                      onChange={event => setFilter(event.target.value)}
                      type="text"
                      placeholder="example.com"
                      defaultValue=""
                    />
                  </label>
                </div>
              </div>
              <div className="cookie-list__list border-tops pad">
                <CookieList
                  cookies={shown}
                  cookieJarId={jar._id}
                  // (with a filter on, those it shows)
                  handleDeleteAll={() => change(cookies => cookies.filter(cookie => !shown.some(one => sameCookie(one, cookie))))}
                  handleCookieAdd={cookie => change(cookies => [cookie, ...cookies])}
                  handleCookieDelete={deleted => change(cookies => cookies.filter(cookie => !sameCookie(deleted, cookie)))}
                  // Set the domain to the filter so that it shows up if we're filtering
                  newCookieDomainName={filter || 'domain.com'}
                />
              </div>
            </div>
          )}
        </ModalBody>
        <ModalFooter>
          <div className="margin-left faint italic txt-sm">
            * Cookies are sent automatically with the requests they match
          </div>
          <button className="btn" onClick={() => modalRef.current?.hide()}>
            Done
          </button>
        </ModalFooter>
      </Modal>
    </OverlayContainer>
  );
};
