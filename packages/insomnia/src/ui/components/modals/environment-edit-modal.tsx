import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';

import { t } from '../../../common/i18n';
import * as models from '../../../models/index';
import type { RequestGroup } from '../../../models/request-group';
import { Modal, type ModalHandle, type ModalProps } from '../base/modal';
import { ModalBody } from '../base/modal-body';
import { ModalFooter } from '../base/modal-footer';
import { ModalHeader } from '../base/modal-header';
import { EnvironmentEditor, type EnvironmentEditorHandle } from '../editors/environment-editor';

interface State {
  requestGroup: RequestGroup | null;
}

interface EnvironmentEditModalOptions {
  requestGroup: RequestGroup;
}
interface EnvironmentEditModalHandle {
  show: (options: EnvironmentEditModalOptions) => void;
  hide: () => void;
}
export const EnvironmentEditModal = forwardRef<EnvironmentEditModalHandle, ModalProps>((props, ref) => {
  const modalRef = useRef<ModalHandle>(null);
  const environmentEditorRef = useRef<EnvironmentEditorHandle>(null);
  const [state, setState] = useState<State>({
    requestGroup: null,
  });

  useImperativeHandle(ref, () => ({
    hide: () => {
      modalRef.current?.hide();
    },
    show: ({ requestGroup }) => {
      setState(state => ({ ...state, requestGroup }));
      modalRef.current?.show();
    },
  }), []);

  const { requestGroup } = state;
  const environmentInfo = {
    object: requestGroup ? requestGroup.environment : {},
    propertyOrder: requestGroup && requestGroup.environmentPropertyOrder,
  };
  const save = async () => {
    const data = requestGroup && environmentEditorRef.current?.takeEdit();
    // the folder as it's stored now: the rest of it may have changed since
    const current = data && await models.requestGroup.getById(requestGroup._id);
    if (current) {
      await models.requestGroup.update(current, {
        environment: data.object,
        environmentPropertyOrder: data.propertyOrder,
      });
    }
  };
  return (
    <Modal ref={modalRef} tall {...props} onBeforeHide={save}>
      {/* the editor shows a table or JSON, so the title names neither */}
      <ModalHeader>{t('Environment Overrides')}</ModalHeader>
      <ModalBody noScroll className="pad-top-sm">
        <EnvironmentEditor
          ref={environmentEditorRef}
          key={requestGroup ? requestGroup._id : 'n/a'}
          environmentInfo={environmentInfo}
          onBlur={save}
        />
      </ModalBody>
      <ModalFooter>
        <div className="margin-left italic txt-sm">
          {t('* Used to override data in the global environment')}
        </div>
        <button className="btn" onClick={() => modalRef.current?.hide()}>
          {t('Close')}
        </button>
      </ModalFooter>
    </Modal >
  );
});
EnvironmentEditModal.displayName = 'EnvironmentEditModal';
