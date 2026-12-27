import React, { useEffect, useMemo, useRef, useState } from 'react';
import { OverlayContainer } from 'react-aria';
import { useRevalidator, useRouteLoaderData } from 'react-router-dom';

import { fuzzyMatch } from '../../../common/misc';
import type { Cookie } from '../../../models/cookie-jar';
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
  const { activeCookieJar } = useRouteLoaderData(':workspaceId') as WorkspaceLoaderData;
  const { revalidate } = useRevalidator();
  useEffect(() => {
    modalRef.current?.show();
  }, []);

  const cookies = useMemo(() => activeCookieJar?.cookies || [], [activeCookieJar]);
  // in the jar as it's stored now: a response may have set others since
  const change = async (update: (cookies: Cookie[]) => Cookie[]) => {
    if (activeCookieJar) {
      await changeCookies(activeCookieJar._id, update);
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
          {activeCookieJar && (
            <div className="cookie-list">
              <div className="pad">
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
