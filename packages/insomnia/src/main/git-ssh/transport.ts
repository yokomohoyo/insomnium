// Git over SSH, for isomorphic-git, which speaks only git's smart HTTP
// protocol: each of its requests of an SSH remote (sync/git/ssh-url.ts) is run
// as git's ssh transport does, over ssh2. GET info/refs runs the service and
// returns its ref advertisement, in the form HTTP gives it; POST runs it again,
// passes over the advertisement, sends the request, and returns what comes back.
import fs from 'fs';
import path from 'path';
import { type AuthMethod, BaseAgent, Client, type ClientChannel, createAgent, type ParsedKey, utils } from 'ssh2';

import { type GitService, parseSshUrl, SSH_KEY_HEADER, SSH_PASSPHRASE_HEADER, sshRequestOf } from '../../sync/git/ssh-url';
import { checkHostKey, fingerprint, hostEntryName, keyType, knownHostsLine } from './known-hosts';
import { hostConfig } from './ssh-config';

export interface GitSshRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array;
}

export interface GitSshResponse {
  statusCode: number;
  statusMessage: string;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface HostToTrust {
  host: string;
  keyType: string;
  fingerprint: string;
  // the host is known with keys of other types, though not this one
  otherTypesKnown: boolean;
}

export interface SshEnvironment {
  // where ~/.ssh is
  home: string;
  // agents to try: a socket, a Windows pipe, or 'pageant' (or, in tests, an agent)
  agents: (string | BaseAgent)[];
  // where a host the user trusts is added
  appKnownHostsFile: string;
  askToTrust: (host: HostToTrust) => Promise<boolean>;
  // how long the connection may take to be ready, in ms (HANDSHAKE_TIMEOUT)
  handshakeTimeout?: number;
}

const DEFAULT_KEYS = ['id_ed25519', 'id_ecdsa', 'id_rsa'];

// not counting the time the user spends in the dialog about the host's key
const HANDSHAKE_TIMEOUT = 30_000;

// A time limit that can be held, and taken up again with what was left
function deadline(ms: number, expired: () => void) {
  let left = ms;
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const hold = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      left -= Date.now() - since;
    }
  };
  return {
    run: () => {
      if (!stopped && !timer) {
        since = Date.now();
        timer = setTimeout(() => {
          stopped = true;
          expired();
        }, Math.max(left, 0));
      }
    },
    hold,
    stop: () => {
      hold();
      stopped = true;
    },
  };
}

// The dialog about a host's key, by host and key: a request that comes to it
// while it's open (background fetches can overlap) waits for its answer
const trusting = new Map<string, Promise<void>>();

// ~/.ssh's files are small and read once a request, as ssh itself reads them
const readText = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const expandHome = (file: string, home: string) => file.replace(/^~(?=$|[\\/])/, home);

const pktLine = (text: string) => `${(text.length + 4).toString(16).padStart(4, '0')}${text}`;

// where a run of pkt-lines ends: just after its flush-pkt (0000), or -1 before it has
export function flushEnd(data: Buffer) {
  let offset = 0;
  while (offset + 4 <= data.length) {
    const length = parseInt(data.subarray(offset, offset + 4).toString('ascii'), 16);
    if (Number.isNaN(length)) {
      throw new Error('The remote answered with something other than git');
    }
    if (length === 0) {
      return offset + 4;
    }
    if (length < 4) {
      // delim-pkt and response-end of protocol v2, not asked for: a line of their own
      offset += 4;
      continue;
    }
    offset += length;
  }
  return -1;
}

// a path as the remote's shell takes it, as git quotes it
const quoted = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

interface KeyFile {
  file: string;
  key: ParsedKey;
}

function loadKeys(files: string[], passphrases: Record<string, string>) {
  const keys: KeyFile[] = [];
  const locked: string[] = [];
  for (const file of [...new Set(files)]) {
    const text = readText(file);
    if (!text) {
      continue;
    }
    const parsed = utils.parseKey(text, passphrases[file] || undefined);
    if (parsed instanceof Error) {
      if (/passphrase|encrypted/i.test(parsed.message)) {
        locked.push(file);
      }
      continue;
    }
    keys.push({ file, key: Array.isArray(parsed) ? parsed[0] : parsed });
  }
  return { keys, locked };
}

// a key file's public half, to know it among the agent's: from the key, or
// from the .pub beside it when the key is locked
function publicKeyOf(file: string, keys: KeyFile[]) {
  const loaded = keys.find(key => key.file === file);
  if (loaded) {
    return loaded.key.getPublicSSH();
  }
  const text = readText(`${file}.pub`);
  const parsed = text ? utils.parseKey(text) : null;
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  return key && !(key instanceof Error) ? key.getPublicSSH() : null;
}

// An agent's keys with the identities asked for first and, when only those
// may be offered (IdentitiesOnly, or a key the repository names), none of
// its others, as ssh offers them
class IdentitiesAgent extends BaseAgent {
  agent: BaseAgent;
  identities: Buffer[];
  only: boolean;

  constructor(agent: BaseAgent, identities: Buffer[], only: boolean) {
    super();
    this.agent = agent;
    this.identities = identities;
    this.only = only;
  }

  getIdentities(callback: (err: Error | null | undefined, keys?: ParsedKey[]) => void) {
    this.agent.getIdentities((err, keys) => {
      if (err || !keys) {
        return callback(err || new Error('The SSH agent listed no keys'));
      }
      const asked = (key: ParsedKey) => this.identities.some(identity => identity.equals(key.getPublicSSH()));
      callback(null, [...keys.filter(asked), ...(this.only ? [] : keys.filter(key => !asked(key)))]);
    });
  }

  sign(...args: Parameters<BaseAgent['sign']>) {
    this.agent.sign(...args);
  }
}

/**
 * Runs one of isomorphic-git's requests of an SSH remote. Keys are offered as
 * ssh offers them: the ones asked for (a key file the repository names, with
 * its passphrase, then ~/.ssh/config's IdentityFile for the host), then the
 * agents', then ~/.ssh/id_*. With IdentitiesOnly, or a key the repository
 * names, only the ones asked for (~/.ssh/id_* when none is), and the agents'
 * copies of them. The host's key must be in ~/.ssh/known_hosts or the app's
 * own list, or be trusted when asked.
 */
export async function gitSshRequest(request: GitSshRequest, env: SshEnvironment): Promise<GitSshResponse> {
  const target = sshRequestOf(request.url);
  const address = target && parseSshUrl(target.sshUrl);
  if (!target || !address) {
    throw new Error(`Not an SSH remote: ${request.url}`);
  }
  // the remote command would take it as an option; git refuses such a path too
  if (address.path.startsWith('-')) {
    throw new Error(`The repository path ${address.path} starts with "-", which git doesn't take as a path.`);
  }
  const sshDir = path.join(env.home, '.ssh');
  const config = hostConfig(readText(path.join(sshDir, 'config')) || '', address.host, env.home);
  const host = config.hostName || address.host;
  const user = address.user || config.user || 'git';
  const port = address.port || config.port || 22;

  const headers = Object.fromEntries(Object.entries(request.headers || {}).map(([name, value]) => [name.toLowerCase(), value]));
  const repositoryKey = headers[SSH_KEY_HEADER] ? expandHome(headers[SSH_KEY_HEADER], env.home) : '';
  // the keys asked for go before the agents' others, which could sign in as
  // another account; ~/.ssh/id_* stand in for them when none is named
  const only = !!repositoryKey || config.identitiesOnly === true;
  const named = [...(repositoryKey ? [repositoryKey] : []), ...config.identityFiles];
  const defaults = DEFAULT_KEYS.map(name => path.join(sshDir, name)).filter(file => !named.includes(file));
  const identities = named.length ? named : defaults;
  const first = loadKeys(named.length || only ? identities : [], repositoryKey ? { [repositoryKey]: headers[SSH_PASSPHRASE_HEADER] || '' } : {});
  const last = loadKeys(only ? [] : defaults, {});
  const keys = [...first.keys, ...last.keys];
  const locked = [...first.locked, ...last.locked];
  const identityKeys = identities.map(file => publicKeyOf(file, keys)).filter((key): key is Buffer => !!key);
  const agents = only && !identityKeys.length ? [] : env.agents;
  const authHandler: AuthMethod[] = [
    ...first.keys.map(({ key }) => ({ type: 'publickey' as const, username: user, key })),
    ...agents.map(agent => ({
      type: 'agent' as const,
      username: user,
      agent: new IdentitiesAgent(typeof agent === 'string' ? createAgent(agent) : agent, identityKeys, only),
    })),
    ...last.keys.map(({ key }) => ({ type: 'publickey' as const, username: user, key })),
  ];

  const client = new Client();
  let hostError: Error | null = null;
  let timedOut = () => {};
  const limit = deadline(env.handshakeTimeout ?? HANDSHAKE_TIMEOUT, () => timedOut());
  const verifyHost = async (key: Buffer) => {
    const files = [path.join(sshDir, 'known_hosts'), path.join(sshDir, 'known_hosts2'), env.appKnownHostsFile];
    const knownHosts = files.map(file => ({ path: file, text: readText(file) || '' }));
    const check = checkHostKey(knownHosts, host, port, key);
    const name = hostEntryName(host, port);
    if (check.status === 'known') {
      return true;
    }
    if (check.status === 'revoked') {
      throw new Error(`The host key of ${name} is revoked (${check.file}, line ${check.line}), so Insomnium won't connect to it.`);
    }
    if (check.status === 'changed') {
      throw new Error(`The host key of ${name} isn't the one trusted for it (${check.file}, line ${check.line}). Someone may be in between. If the host has changed its key, delete that line and connect again to trust the new one.`);
    }
    const asked = [env.appKnownHostsFile, name, fingerprint(key)].join('\n');
    let answer = trusting.get(asked);
    if (!answer) {
      answer = (async () => {
        const trusted = await env.askToTrust({ host: name, keyType: keyType(key), fingerprint: fingerprint(key), otherTypesKnown: check.otherTypesKnown });
        if (!trusted) {
          throw new Error(`Not connected: the host key of ${name} wasn't trusted.`);
        }
        await fs.promises.mkdir(path.dirname(env.appKnownHostsFile), { recursive: true });
        // on a line of its own, also after one edited by hand that has no end
        const text = readText(env.appKnownHostsFile) || '';
        const start = text && !text.endsWith('\n') ? '\n' : '';
        await fs.promises.appendFile(env.appKnownHostsFile, `${start}${knownHostsLine(host, port, key)}\n`);
      })().finally(() => trusting.delete(asked));
      trusting.set(asked, answer);
    }
    // the time the user takes to answer isn't the connection's
    limit.hold();
    try {
      await answer;
    } finally {
      limit.run();
    }
    return true;
  };

  try {
    await new Promise<void>((resolve, reject) => {
      timedOut = () => {
        reject(new Error(`Couldn't connect to ${host}:${port} over SSH: Timed out while waiting for handshake`));
        client.destroy();
      };
      client.on('ready', () => {
        limit.stop();
        resolve();
      });
      client.on('error', err => {
        // an agent that isn't running: the next way of signing in is tried
        if (err.level === 'agent') {
          return;
        }
        limit.stop();
        if (hostError) {
          return reject(hostError);
        }
        if (/authentication methods failed/i.test(err.message)) {
          const tried = [...first.keys.map(({ file }) => file), ...(agents.length ? ['the SSH agent'] : []), ...last.keys.map(({ file }) => file)];
          const lockedNote = locked.length ? ` ${locked.join(', ')} ${locked.length === 1 ? 'needs its' : 'need their'} passphrase: set it in the repository's settings, or add the key to the SSH agent.` : '';
          return reject(new Error(`${user}@${host} didn't accept ${tried.length ? `the keys tried (${tried.join(', ')})` : 'a key: none was found in the SSH agent or ~/.ssh'}.${lockedNote}`));
        }
        reject(new Error(`Couldn't connect to ${host}:${port} over SSH: ${err.message}`));
      });
      limit.run();
      client.connect({
        host,
        port,
        username: user,
        // limit stands in for it: ssh2's own would run on while the dialog is open
        readyTimeout: 0,
        keepaliveInterval: 15_000,
        authHandler,
        hostVerifier: (key, verify) => {
          verifyHost(key).then(verify, err => {
            hostError = err;
            verify(false);
          });
        },
      });
    });
    return await run(client, target.service, address.path, target.advertisement ? undefined : Buffer.from(request.body || []));
  } finally {
    client.end();
  }
}

// runs the service: without a body, its advertisement is all that's wanted
async function run(client: Client, service: GitService, repoPath: string, body?: Buffer): Promise<GitSshResponse> {
  const channel = await new Promise<ClientChannel>((resolve, reject) => {
    client.exec(`${service} ${quoted(repoPath)}`, (err, stream) => (err ? reject(err) : resolve(stream)));
  });
  return new Promise((resolve, reject) => {
    // the advertisement, joined as it comes to find its end; what follows it
    // (a pack, which can be large) is kept in pieces and joined once
    let advertisement = Buffer.alloc(0);
    const rest: Buffer[] = [];
    let errors = '';
    let advertised = -1;
    channel.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    channel.on('data', (chunk: Buffer) => {
      if (advertised !== -1) {
        rest.push(chunk);
        return;
      }
      advertisement = Buffer.concat([advertisement, chunk]);
      try {
        advertised = flushEnd(advertisement);
      } catch (err) {
        channel.close();
        return reject(err);
      }
      if (advertised === -1) {
        return;
      }
      rest.push(advertisement.subarray(advertised));
      advertisement = advertisement.subarray(0, advertised);
      if (body) {
        channel.end(body);
      } else {
        // nothing wanted, which ends the service
        channel.end('0000');
      }
    });
    channel.on('close', (code: number | null) => {
      if (advertised === -1) {
        return reject(new Error(errors.trim() || `${service} ended before listing the repository's refs${code ? ` (exit ${code})` : ''}`));
      }
      if (body) {
        const result = Buffer.concat(rest);
        if (!result.length && errors.trim()) {
          return reject(new Error(errors.trim()));
        }
        return resolve({ statusCode: 200, statusMessage: 'OK', headers: { 'content-type': `application/x-${service}-result` }, body: result });
      }
      const head = Buffer.from(`${pktLine(`# service=${service}\n`)}0000`);
      resolve({
        statusCode: 200,
        statusMessage: 'OK',
        headers: { 'content-type': `application/x-${service}-advertisement` },
        body: Buffer.concat([head, advertisement]),
      });
    });
  });
}
