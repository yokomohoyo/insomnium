import {
  getAppDefaultDarkTheme,
  getAppDefaultLightTheme,
  getAppDefaultTheme,
} from '../common/constants';
import { database as db } from '../common/database';
import * as hotkeys from '../common/hotkeys';
import { createQueue } from '../common/one-at-a-time';
import { HttpVersions, type KeyboardShortcut, type KeyCombination, type PluginConfig, type Settings as BaseSettings, UpdateChannel } from '../common/settings';
import type { BaseModel } from './index';

export type Settings = BaseModel & BaseSettings;
export const name = 'Settings';
export const type = 'Settings';
export const prefix = 'set';
export const canDuplicate = false;
export const canSync = false;

export type ThemeSettings = Pick<Settings, 'autoDetectColorScheme' | 'lightTheme' | 'darkTheme' | 'theme'>;

export const isSettings = (model: Pick<BaseModel, 'type'>): model is Settings => (
  model.type === type
);

export function init(): BaseSettings {
  return {
    autoDetectColorScheme: true,
    // a settings doc from before 0.5 hasn't it: migrate() sees false
    autoDetectColorSchemeDefaulted: false,
    autoHideMenuBar: true,
    autocompleteDelay: 1200,
    checkForNewReleases: false,
    clearOAuth2SessionOnRestart: true,
    darkTheme: getAppDefaultDarkTheme(),
    deviceId: null,
    disableHtmlPreviewJs: true,
    disableResponsePreviewLinks: false,
    disableUpdateNotification: false,
    editorFontSize: 11,
    editorIndentSize: 2,
    editorIndentWithTabs: true,
    editorKeyMap: 'default',
    editorLineWrapping: true,
    enableAnalytics: false,
    showVariableSourceAndValue: false,
    filterResponsesByEnv: false,
    followRedirects: true,
    fontInterface: null,
    fontMonospace: null,
    fontSize: 13,
    fontVariantLigatures: false,
    forceVerticalLayout: false,
    hotKeyRegistry: hotkeys.newDefaultRegistry(),
    httpProxy: '',
    httpsProxy: '',
    legacyTls: false,
    language: '',
    lightTheme: getAppDefaultLightTheme(),
    maxHistoryResponses: 20,
    maxRedirects: 10,
    maxTimelineDataSizeKB: 10,
    noProxy: '',
    nunjucksPowerUserMode: false,
    pluginConfig: {},
    pluginPath: '',
    pluginRegistry: '',
    preferredHttpVersion: HttpVersions.default,
    proxyEnabled: false,
    useSystemProxy: false,
    showPasswords: false,
    theme: getAppDefaultTheme(),
    // milliseconds
    timeout: 30_000,
    updateAutomatically: false, //do not auto
    updateChannel: UpdateChannel.stable,
    useBulkHeaderEditor: false,
    useBulkParametersEditor: false,
    validateAuthSSL: true,
    validateSSL: true,
    useSystemCertificates: false,
    allowedEnvironmentVariables: '',
    dotenvFile: '',
    allowedSecrets: '',
    bufToken: '',
    githubToken: '',
    mcpEnabled: false,
    mcpPort: 0,
    mcpToken: '',
    aiBaseUrl: '',
    aiModel: '',
    aiApiKey: '',
    teamServers: [],
  };
}

export function migrate(doc: Settings) {
  try {
    doc = migrateEnsureHotKeys(doc);
    doc = migrateFollowOsColorScheme(doc);
    return doc;
  } catch (e) {
    console.log('[db] Error during settings migration', e);
    throw e;
  }
}

export async function all() {
  let settingsList = await db.all<Settings>(type);

  if (settingsList?.length === 0) {
    settingsList = [await getOrCreate()];
  }

  return settingsList;
}

async function create() {
  const settings = await db.docCreate<Settings>(type);
  return settings;
}

export async function update(settings: Settings, patch: Partial<Settings>) {
  const updatedSettings = await db.docUpdate<Settings>(settings, patch);
  return updatedSettings;
}

export async function patch(patch: Partial<Settings>) {
  const settings = await getOrCreate();
  const updatedSettings = await db.docUpdate<Settings>(settings, patch);
  return updatedSettings;
}

const inTurn = createQueue();

// Changes one plugin's settings, in those stored now: the others' may have
// changed since the caller read them (its full access taken away, say)
export const patchPlugin = (name: string, patch: Partial<PluginConfig>) => inTurn('pluginConfig', async () => {
  const settings = await getOrCreate();
  const pluginConfig = settings.pluginConfig || {};
  const current = Object.hasOwn(pluginConfig, name) ? pluginConfig[name] : { disabled: false };
  return update(settings, { pluginConfig: { ...pluginConfig, [name]: { ...current, ...patch } } });
});

// Changes one keyboard shortcut, in those stored now: another window may have
// changed others since this one read them
export const changeShortcut = (shortcut: KeyboardShortcut, change: (combinations: KeyCombination[]) => KeyCombination[]) => inTurn('hotKeyRegistry', async () => {
  const settings = await getOrCreate();
  // a copy: getPlatformKeyCombinations gives this platform's list itself
  const bindings: typeof settings.hotKeyRegistry[typeof shortcut] = JSON.parse(JSON.stringify(settings.hotKeyRegistry[shortcut] ?? hotkeys.newDefaultRegistry()[shortcut]));
  const combinations = hotkeys.getPlatformKeyCombinations(bindings);
  combinations.splice(0, combinations.length, ...change([...combinations]));
  return update(settings, { hotKeyRegistry: { ...settings.hotKeyRegistry, [shortcut]: bindings } });
});

export async function getOrCreate() {
  const results = await db.all<Settings>(type) || [];

  if (results.length === 0) {
    return await create();
  }
  return results[0];
}

// Up to 0.4 the theme didn't follow the OS's light or dark unless asked to. An
// install still on the out-of-the-box theme follows it now, as a new one does;
// one with a theme chosen keeps it. Once: turned off after, it stays off.
export function migrateFollowOsColorScheme(settings: Settings): Settings {
  if (settings.autoDetectColorSchemeDefaulted) {
    return settings;
  }
  const outOfTheBox = settings.theme === getAppDefaultTheme()
    && settings.lightTheme === getAppDefaultLightTheme()
    && settings.darkTheme === getAppDefaultDarkTheme();
  return {
    ...settings,
    autoDetectColorScheme: settings.autoDetectColorScheme || outOfTheBox,
    autoDetectColorSchemeDefaulted: true,
  };
}

/**
 * Ensure map is updated when new hotkeys are added
 */
function migrateEnsureHotKeys(settings: Settings): Settings {
  const defaultHotKeyRegistry = hotkeys.newDefaultRegistry();

  // Remove any hotkeys that are no longer in the default registry
  const hotKeyRegistry = (Object.keys(settings.hotKeyRegistry) as KeyboardShortcut[]).reduce((newHotKeyRegistry, key) => {
    if (key in defaultHotKeyRegistry) {
      newHotKeyRegistry[key] = settings.hotKeyRegistry[key];
    }

    return newHotKeyRegistry;
  }, {} as Settings['hotKeyRegistry']);

  settings.hotKeyRegistry = { ...defaultHotKeyRegistry, ...hotKeyRegistry };
  return settings;
}
