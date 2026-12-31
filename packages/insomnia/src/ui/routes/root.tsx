import '../css/styles.css';

import type { IconProp } from '@fortawesome/fontawesome-svg-core';
import type { IpcRendererEvent } from 'electron';
import React, { Fragment, useEffect, useRef, useState } from 'react';
import {
  Breadcrumbs,
  Button,
  Item,
  Link,
  Tooltip,
  TooltipTrigger,
} from 'react-aria-components';
import {
  type LoaderFunction,
  NavLink,
  Outlet,
  useLoaderData,
  useLocation,
  useNavigate,
  useParams,
  useRouteLoaderData,
} from 'react-router-dom';

/**** ><> ↑ --------- Imports */
import { isDevelopment } from '../../common/constants';
import { t } from '../../common/i18n';
import { assertValidThemeName } from '../../main/validate-package-spec';
import * as models from '../../models';
import { DEFAULT_ORGANIZATION_ID } from '../../models/organization';
import type { Settings } from '../../models/settings';
import { isDesign } from '../../models/workspace';
import { reloadPlugins } from '../../plugins';
import { createPlugin } from '../../plugins/create';
import { type PluginTheme, setTheme, themeFromLinkParam } from '../../plugins/misc';
import { type Action, useActions } from '../actions';
/**** ><> ↑ --------- Account and Models */
import { inDialog } from '../components/base/modal';
import { ConsoleDrawer } from '../components/console-drawer';
import { WorkspaceDropdown } from '../components/dropdowns/workspace-dropdown';
import { Hotkey } from '../components/hotkey';
import { Icon } from '../components/icon';
import { useDocBodyKeyboardShortcuts } from '../components/keydown-binder';
import { showError, showModal } from '../components/modals';
import { AlertModal } from '../components/modals/alert-modal';
import { AskModal } from '../components/modals/ask-modal';
import { DecoderModal } from '../components/modals/decoder-modal';
import { ImportModal } from '../components/modals/import-modal';
import { LinkMessage } from '../components/modals/link-message';
import { RequestSwitcherModal } from '../components/modals/request-switcher-modal';
import {
  /**** ><> ↑ --------- Modal Components */
  SettingsModal,
  showSettingsModal,
  TAB_INDEX_PLUGINS,
  TAB_INDEX_SHORTCUTS,
  TAB_INDEX_THEMES } from '../components/modals/settings-modal';
import { Toast } from '../components/toast';
import { AppHooks } from '../containers/app-hooks';
import { NunjucksEnabledProvider } from '../context/nunjucks/nunjucks-enabled-context';
/**** ><> ↑ --------- Settings and Themes */
import { useSettingsPatcher } from '../hooks/use-request';
import { tx } from '../tx';
import Modals from './modals';
import { organizationPath, projectPath, workspacePath } from './paths';
import type { WorkspaceLoaderData } from './workspace';

/**** ><> ↑ --------- Hooks and Containers */

export interface RootLoaderData {
  settings: Settings;
}

export const loader: LoaderFunction = async (): Promise<RootLoaderData> => {
  return {
    settings: await models.settings.getOrCreate(),
  };
};
/**** ><> ↑ --------- Root Loader Data */

/**** ><> ↑ --------- Helper Function */

// a workspace's views, in the rail; each link's text stays the route's own word
const WORKSPACE_VIEWS: { path: string; icon: IconProp & string; label: () => string }[] = [
  { path: 'spec', icon: 'file-lines', label: () => t('spec') },
  { path: 'debug', icon: 'arrow-right-arrow-left', label: () => t('requests') },
  { path: 'test', icon: 'flask', label: () => t('test') },
  { path: 'flows', icon: 'diagram-project', label: () => t('flows') },
];

const RAIL_ITEM = 'flex flex-col items-center justify-center gap-[2px] w-[52px] py-[--padding-xs] rounded-md no-underline hover:no-underline text-[--hl] hover:text-[--color-font] hover:bg-[--hl-xs] outline-none focus-visible:ring-1 focus-visible:ring-[--hl-md] transition-colors';
const RAIL_BUTTON = 'flex items-center justify-center w-9 h-9 rounded-md text-[--hl] hover:text-[--color-font] hover:bg-[--hl-xs] aria-pressed:bg-[--hl-sm] aria-pressed:text-[--color-font] outline-none focus-visible:ring-1 focus-visible:ring-[--hl-md] transition-colors';
const TOOLTIP = 'border select-none text-sm min-w-max border-solid border-[--hl-sm] shadow-lg bg-[--color-bg] text-[--color-font] px-4 py-2 rounded-md focus:outline-none';

// a place in the rail: an icon over its name
const RailLink = ({ label, icon, to, active }: { label: string; icon: IconProp; to: string; active?: boolean }) => (
  <NavLink
    to={to}
    className={({ isActive }) => `${RAIL_ITEM} ${(active ?? isActive) ? 'bg-[--hl-sm] text-[--color-font]' : ''}`}
  >
    <span className="flex items-center justify-center w-7 h-7">
      <Icon icon={icon} />
    </span>
    <span className="text-[10px] leading-tight capitalize">{label}</span>
  </NavLink>
);

const Root = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { settings } = useLoaderData() as RootLoaderData;

  const workspaceData = useRouteLoaderData(
    ':workspaceId'
  ) as WorkspaceLoaderData | null;
  const [importUri, setImportUri] = useState('');
  const [isConsoleOpen, setConsoleOpen] = useState(false);
  const [isDecoderOpen, setDecoderOpen] = useState(false);
  const patchSettings = useSettingsPatcher();

  // (with the query it was opened with: the sort order, a filter)
  const search = useRef(location.search);
  search.current = location.search;
  useEffect(() => {
      navigate({
        pathname: location.pathname,
        search: search.current,
        hash: 'revalidate=true',
      });
  }, [location.pathname, navigate]);

  // (database changes revalidate the routes: revalidate-on-changes.ts)

  useEffect(() => {
    return window.main.on(
      'shell:open',
      async (_: IpcRendererEvent, url: string) => {
        // Get the url without params
        let parsedUrl;
        try {
          parsedUrl = new URL(url);
        } catch (err) {
          console.log('Invalid args, expected insomnia://x/y/z', url);
          return;
        }
        let urlWithoutParams = url.substring(0, url.indexOf('?')) || url;
        const params = Object.fromEntries(parsedUrl.searchParams);
        // Change protocol for dev redirects to match switch case
        if (isDevelopment()) {
          urlWithoutParams = urlWithoutParams.replace(
            'insomniadev://',
            'insomnia://'
          );
        }
        switch (urlWithoutParams) {
          case 'insomnia://app/alert':
            showModal(AlertModal, {
              title: t('Message from a Link'),
              message: <LinkMessage title={params.title} message={params.message} />,
            });
            break;

          case 'insomnia://app/import':
            setImportUri(params.uri);
            break;

          case 'insomnia://plugins/install':
            showModal(AskModal, {
              title: t('Plugin Install'),
              message: (
                <>
                  {tx('Do you want to install {name}?', { name: <code>{params.name}</code> })} {t('It runs in a sandbox, without Node.js or the network, unless you allow it full access in Preferences → Plugins.')}
                </>
              ),
              yesText: t('Install'),
              noText: t('Cancel'),
              onDone: async (isYes: boolean) => {
                if (isYes) {
                  try {
                    await window.main.installPlugin(params.name);
                    showModal(SettingsModal, { tab: TAB_INDEX_PLUGINS });
                  } catch (err) {
                    showError({
                      title: t('Plugin Install'),
                      message: t('Failed to install plugin'),
                      error: err.message,
                    });
                  }
                }
              },
            });
            break;

          case 'insomnia://plugins/theme': {
            let parsedTheme: PluginTheme;
            try {
              parsedTheme = themeFromLinkParam(params.theme);
              // Reject before showing the modal - a malicious deep link should not
              // get to display a confirmation dialog that, if accepted, would write
              // outside the plugins directory.
              assertValidThemeName(parsedTheme.name);
            } catch (err) {
              showError({
                title: t('Install Theme'),
                message: t("The link's theme couldn't be read"),
                error: err.message,
              });
              break;
            }
            showModal(AskModal, {
              title: t('Install Theme'),
              message: (
                <>
                  {tx('Do you want to install {name}?', { name: <code>{parsedTheme.displayName}</code> })}
                </>
              ),
              yesText: t('Install'),
              noText: t('Cancel'),
              onDone: async (isYes: boolean) => {
                if (isYes) {
                  const mainJsContent = `module.exports.themes = [${JSON.stringify(
                    parsedTheme,
                    null,
                    2
                  )}];`;
                  try {
                  await createPlugin(
                    `theme-${parsedTheme.name}`,
                    '0.0.1',
                    mainJsContent
                  );
                  patchSettings({ theme: parsedTheme.name });
                  await reloadPlugins();
                  await setTheme(parsedTheme.name, (await models.settings.getOrCreate()).autoDetectColorScheme);
                  } catch (err) {
                    // such as one that's installed already
                    showError({ title: t('Install Theme'), message: err.message, error: err });
                  }
                  showModal(SettingsModal, { tab: TAB_INDEX_THEMES });
                }
              },
            });
            break;
          }

          case 'insomnia://app/auth/finish': {

            break;
          }

          default: {
            console.log(`Unknown deep link: ${url}`);
          }
        }
      }
    );
  }, [patchSettings]);

  const { organizationId, projectId, workspaceId } = useParams() as {
    organizationId: string;
    projectId?: string;
    workspaceId?: string;
  };

  const [switcher, setSwitcher] = useState<'all' | 'recent' | null>(null);
  // it's of the collection it was opened in, which can go meanwhile (deleted in another window)
  useEffect(() => setSwitcher(null), [workspaceId]);
  const onRequests = /\/debug(\/|$)/.test(location.pathname);
  useDocBodyKeyboardShortcuts({
    // (in the switcher, which is a dialog, these keys move the selection)
    request_showRecent: () => onRequests && !inDialog() && setSwitcher('recent'),
    request_showRecentPrevious: () => onRequests && !inDialog() && setSwitcher('recent'),
    request_quickSwitch: () => workspaceData && !inDialog() && setSwitcher('all'),
  });
  const views = WORKSPACE_VIEWS.filter(({ path }) => path !== 'spec' || (workspaceData && isDesign(workspaceData.activeWorkspace)));
  useActions('app', [
    ...views.map(({ path, icon, label }): Action => ({
      id: `view-${path}`,
      // the route's word, with a capital as in the rail
      label: label().replace(/^./u, first => first.toUpperCase()),
      icon,
      group: 'view',
      run: () => navigate(workspacePath({ organizationId, projectId, workspaceId }, path)),
    })),
    { id: 'projects', label: t('Projects'), icon: 'folder-open', group: 'view', run: () => navigate(projectPath({ organizationId, projectId })) },
    { id: 'console', label: t('Console'), icon: 'terminal', group: 'app', run: () => setConsoleOpen(true) },
    { id: 'decoder', label: t('Decoder'), words: 'base64 jwt', icon: 'code', group: 'app', run: () => setDecoderOpen(true) },
    { id: 'preferences', label: t('Preferences'), words: t('Settings'), icon: 'gear', group: 'app', hotKey: 'preferences_showGeneral', run: showSettingsModal },
    { id: 'keyboard-shortcuts', label: t('Keyboard Shortcuts'), icon: 'gear', group: 'app', hotKey: 'preferences_showKeyboardShortcuts', run: () => showModal(SettingsModal, { tab: TAB_INDEX_SHORTCUTS }) },
  ]);

  const crumbs = workspaceData
    ? [
        {
          id: workspaceData.activeProject._id,
          label: workspaceData.activeProject.name,
          node: (
            <Link data-testid="project">
              <NavLink
                to={projectPath({ organizationId, projectId: workspaceData.activeProject._id })}
                title={t('All collections in {name}', { name: workspaceData.activeProject.name })}
                className="flex items-center gap-1.5 px-1.5 py-0.5 -mx-1.5 rounded-sm no-underline text-[--hl] hover:text-[--color-font] hover:bg-[--hl-xs] transition-colors"
              >
                <Icon icon="folder-open" className="text-xs" />
                {workspaceData.activeProject.name}
              </NavLink>
            </Link>
          ),
        },
        {
          id: workspaceData.activeWorkspace._id,
          label: workspaceData.activeWorkspace.name,
          node: <WorkspaceDropdown />,
        },
      ]
    : [];

  return (
      <NunjucksEnabledProvider>
        <AppHooks />
        <div className="app">
          <Modals />
          {/* triggered by insomnia://app/import */}
          {importUri && (
            <ImportModal
              onHide={() => setImportUri('')}
              projectName="Insomnium"
              organizationId={organizationId}
              from={{ type: 'uri', defaultValue: importUri }}
            />
          )}
          <div className="w-full h-full divide-x divide-solid divide-y divide-[--hl-md] grid-template-app-layout grid relative bg-[--color-bg]">
            {workspaceData && (
              <header className="[grid-area:Header] flex items-center gap-[--padding-md] h-[--line-height-xs] px-[--padding-md]">
                <Breadcrumbs items={crumbs}>
                  {item => (
                    <Item key={item.id} id={item.id}>
                      {item.node}
                    </Item>
                  )}
                </Breadcrumbs>
                <span className="flex-1" />
                <Button
                  aria-label={t('Search requests and actions')}
                  onPress={() => setSwitcher('all')}
                  className="flex items-center gap-2 w-64 max-w-[30vw] px-[--padding-sm] py-[--padding-xxs] rounded-md border border-solid border-[--hl-md] text-[--hl] text-xs hover:border-[--hl] hover:bg-[--hl-xxs] focus:ring-1 focus:ring-[--hl-md] transition-colors"
                >
                  <Icon icon="search" />
                  <span className="flex-1 truncate text-left">{t('Search requests and actions')}</span>
                  <Hotkey className="flex-shrink-0" keyBindings={settings.hotKeyRegistry.request_quickSwitch} />
                </Button>
                <span className="flex-1" />
              </header>
            )}
            <nav aria-label={t('App')} className="[grid-area:Navbar] flex flex-col items-center gap-[--padding-xs] w-full h-full overflow-y-auto py-[--padding-sm]">
              {/* the breadcrumb leads back from a collection; pages outside the
                  projects (import, updates) have only this */}
              {!location.pathname.includes('organization') && (
                <RailLink
                  label={t('Projects')}
                  icon="folder-open"
                  to={localStorage.getItem('requester_locationHistoryEntry') || organizationPath(DEFAULT_ORGANIZATION_ID)}
                />
              )}
              {workspaceData?.activeWorkspace && (
                <Fragment>
                  {views.map(view => (
                    <RailLink
                      key={view.path}
                      label={view.label()}
                      icon={view.icon}
                      to={workspacePath({ organizationId, projectId, workspaceId }, view.path)}
                    />
                  ))}
                </Fragment>
              )}
              <span className="flex-1" />
              <TooltipTrigger>
                <Button
                  data-testid="console-button"
                  aria-label={t('Console')}
                  aria-pressed={isConsoleOpen}
                  className={RAIL_BUTTON}
                  onPress={() => setConsoleOpen(!isConsoleOpen)}
                >
                  <Icon icon="terminal" />
                </Button>
                <Tooltip placement="right" offset={8} className={TOOLTIP}>{t('Console')}</Tooltip>
              </TooltipTrigger>
              <TooltipTrigger>
                <Button
                  data-testid="decoder-button"
                  aria-label={t('Decoder')}
                  className={RAIL_BUTTON}
                  onPress={() => setDecoderOpen(true)}
                >
                  <Icon icon="code" />
                </Button>
                <Tooltip placement="right" offset={8} className={TOOLTIP}>{t('Decoder')}</Tooltip>
              </TooltipTrigger>
              <TooltipTrigger>
                <Button
                  data-testid="settings-button"
                  aria-label={t('Preferences')}
                  className={RAIL_BUTTON}
                  onPress={showSettingsModal}
                >
                  <Icon icon="gear" />
                </Button>
                <Tooltip placement="right" offset={8} className={`${TOOLTIP} flex items-center gap-2`}>
                  {t('Preferences')}
                  <Hotkey keyBindings={settings.hotKeyRegistry.preferences_showGeneral} />
                </Tooltip>
              </TooltipTrigger>
            </nav>
            <Outlet />
            {isConsoleOpen && <ConsoleDrawer onClose={() => setConsoleOpen(false)} />}
            {workspaceData && switcher && <RequestSwitcherModal mode={switcher} onHide={() => setSwitcher(null)} />}
            {isDecoderOpen && <DecoderModal onHide={() => setDecoderOpen(false)} />}
          </div>

          <Toast checkForNewReleases={settings.checkForNewReleases} />
        </div>
    </NunjucksEnabledProvider>
  );
};

export default Root;
/**** ><> ↑ --------- Export */
