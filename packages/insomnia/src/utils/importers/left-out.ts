import { oneLine } from '../../common/shown-text';

// What a file has that an import doesn't bring in, for the import dialog's
// "Not imported" list, MCP's import_collection and the headless server's log
export interface LeftOut {
  // what it is, in English and in the singular: 'Mock server', 'gRPC request'
  what: string;
  // its own name in the file, when it has one
  name?: string;
  // why, or what to do about it: a sentence without a full stop
  why?: string;
}

export type ReportLeftOut = (item: LeftOut) => void;

export const KEPT_AS_TEXT = "Insomnium doesn't run it: it's kept as text in the description";

const ADDRESS = /\/|\}\}|[\w-]\.[\w-]|^localhost\b|:\d+$/i;

// An address without its user name and password. isCut: its @ was in what has
// been cut off it.
const withoutUser = (address: string, isCut = false) => {
  const scheme = address.indexOf('://');
  const start = scheme === -1 ? 0 : scheme + 3;
  const slash = address.indexOf('/', start);
  const colon = address.indexOf(':', start);
  // (one before a port isn't a password's)
  const hasPassword = colon !== -1 && (slash === -1 || colon < slash) && !/^\d*(\/|$)/.test(address.slice(colon + 1));
  if (isCut) {
    return hasPassword ? address.slice(0, start) : address;
  }
  const at = address.lastIndexOf('@');
  const isUser = at >= start && (scheme !== -1 && (slash === -1 || at < slash) || hasPassword && colon < at);
  return isUser ? address.slice(0, start) + address.slice(at + 1) : address;
};

// Where an address's query string or hash starts, or -1
const queryAt = (word: string) => {
  const at = word.search(/[?#]/);
  const address = word.slice(0, at);
  const query = word.slice(at);
  return at !== -1 && (query.includes('=') || ADDRESS.test(address) && (query.length > 1 || address.includes('://'))) ? at : -1;
};

// Text up to the first address with a query string or hash, which can have
// spaces in it too. A ? or # that isn't an address's stays.
const withoutQuery = (text: string) => {
  const shown: string[] = [];
  for (const word of text.split(/(\s+)/)) {
    const at = queryAt(word);
    if (at !== -1) {
      shown.push(withoutUser(word.slice(0, at), word.includes('@', at)));
      break;
    }
    // (a password can have a ? or # of its own)
    const bare = withoutUser(word);
    const bareAt = queryAt(bare);
    shown.push(bareAt === -1 ? bare : bare.slice(0, bareAt));
    if (bareAt !== -1) {
      break;
    }
  }
  return shown.join('');
};

// An item's own name, as a report shows it. A file can hold anything there, and
// some formats name a request after its URL, whose query string, hash or user
// name can be a secret.
export const shownName = (name: unknown): string => {
  if (typeof name !== 'string' && typeof name !== 'number') {
    return '';
  }
  return oneLine(withoutQuery(String(name).replace(/\p{Cf}/gu, '')).slice(0, 1000));
};

// What an importer reports with: a kind, the item's name, whatever it is in the
// file, and why
export const reporter = (report?: ReportLeftOut) => (what: string, name?: unknown, why?: string) => {
  const shown = shownName(name);
  report?.({ what, ...(shown ? { name: shown } : {}), ...(why ? { why } : {}) });
};

export type LeaveOut = ReturnType<typeof reporter>;

export const TOKEN_IN_HEADER = 'Its OAuth 2 token is sent in a header, not in the URL';

export const noSuchAuth = (type: unknown) => `Insomnium has no "${oneLine(shownName(type), 30)}" auth, so it's sent without it`;
