import { type MatrixRow, SIGNED_OUT_ROLE } from '../common/access-matrix';
import { changeEnvironmentData } from '../common/environment-secrets';
import type { AuditSeverity } from '../common/response-audit';
import { SECURITY_RULES } from '../common/security-rules';
import { RATE_LIMIT_MOST, RATE_LIMIT_REQUESTS, securityTestMaxRequests } from '../common/security-tests';
import * as models from '../models';
import type { Workspace } from '../models/workspace';
import { describeCell, notableCells, noteOf } from '../network/access-matrix-report';
import type { AccessMatrixSummary, MatrixUser } from '../network/access-matrix-run';
import type { BaselineComparison, BaselineEntry } from '../network/security-baseline';
import type { SecurityRunItem, SecurityRunSummary } from '../network/security-run';
import { sendingEnvironment } from './run';
import { emptySources, GIT_USAGE, requireSources, type Sources, SOURCES_USAGE, takeSourceOption } from './sources';

// `insomnium-server security`: the app's Security Checks for CI. It tests each
// GET and HEAD in the collection and looks at their answers, and exits 1 when
// it finds something as severe as --fail-on.
//
// The app asks before it sends anything. Here there is nobody to ask, so the
// go-ahead is on the command line, every time: --i-may-test-this-api. It has
// no default, and can't come from the environment or a collection. Where it
// may send is the pipeline's own business: INSOMNIUM_ALLOWED_HOSTS narrows it,
// as it does for `run`, and any host is allowed without it.

export const ALLOW_FLAG = '--i-may-test-this-api';

const SEVERITIES: AuditSeverity[] = ['high', 'medium', 'low', 'info'];
export type FailOn = AuditSeverity | 'none';

export interface SecurityConfig extends Sources {
  // the go-ahead: the flag was given
  allowed: boolean;
  // the access matrix in place of the checks: who may make which request
  matrix?: true;
  environment?: string;
  // a sub environment with another user's credentials, by name
  otherEnvironment?: string;
  // a sub environment whose user has less privilege than the requests need, by name
  lowerEnvironment?: string;
  // how many times in a row a request is sent, looking for a rate limit
  rateLimitRequests?: number;
  folder?: string;
  // the least severe finding that fails the run
  failOn: FailOn;
  // rules to leave out, by id
  ignore: string[];
  // an earlier run's JSON report: only findings it doesn't have fail the run
  baseline?: string;
  markdown?: string;
  html?: string;
  json?: string;
  sarif?: string;
  allowedHosts: string[];
  variables: Record<string, string>;
  validateSSL: boolean;
  allowedEnvironmentVariables: string;
  allowedSecrets: string;
}

export const SECURITY_USAGE = `Usage: insomnium-server security (--collection <file> | --repo <url or directory>) ${ALLOW_FLAG} [--folder <name>] [--env <name>] [options]

Checks the collection's HTTP requests as the app's Security Checks does, by the
OWASP API Security Top 10. A GET or HEAD is sent again up to ${securityTestMaxRequests()} times, changed a
little each time (without its credentials, with a forged token, from another
site, with a quote in a parameter, ${RATE_LIMIT_REQUESTS} times in a row), and its answer looked
at. Any other request is never sent. Nothing sent is kept.

Exits 1 when a finding is as severe as --fail-on, or a request that should have
been tested couldn't be (it got no successful answer to compare with, say); 2 when the run can't start. With --baseline, only a
finding the baseline doesn't have fails the run.

With --matrix, it compares who may make which request instead: each GET and HEAD
is sent as each of the collection's test users, and signed out, and the answers are
held against what the requests say each role may do. No other request is sent,
but those a GET's response tag asks for: they're listed first. A user with a sign-in request
is signed in first. Exits 1 when an answer isn't as expected, a user or a request
with an expectation couldn't be tested or was unclear, a role with an expectation
has no test user, or the run stopped early; 2 when it can't start, or nothing
has an expectation. It takes --folder, --markdown,
--html and --json, and none of the other options below.

Run it only against an API you're allowed to test. ${ALLOW_FLAG} says
that you are: it is required on the command line, every time.

${SOURCES_USAGE}
  --matrix      run the access matrix
  --folder      only the requests in this folder: its name, or a path like "Users/Admin"
  --env         the sub environment to send with, by name
  --as          a sub environment holding another user's credentials, by name: each
                request is also sent once as them, to see whether they get the first
                user's data
  --as-lower    for requests only some users may make: a sub environment whose user
                may not, by name. Each is also sent once as them, and anything but a
                refusal is a finding. It is tried on the requests the collection marks
                as only for some API users; when it marks none, on every request (use --folder)
  --rate-limit-requests  how many times in a row a request is sent, looking for a
                rate limit (default ${RATE_LIMIT_REQUESTS}; 0 leaves that test out). A limit
                above this number wouldn't show
  --fail-on     the least severe finding that fails the run: high (the default),
                medium, low, info, or none to never fail
  --ignore      rules to leave out, by id, comma-separated (the ids are in a JSON report)
  --baseline    an earlier run's JSON report (written with --json). Findings it has
                are known: they are still listed, and don't fail the run. What it
                has that this run no longer finds is listed too, and what this
                run couldn't check
  --markdown    write a Markdown report to this file
  --html        write an HTML report to this file: one page that stands alone
  --json        write a JSON report to this file
  --sarif       write a SARIF 2.1.0 report to this file

Environment:
  INSOMNIUM_ALLOWED_HOSTS  comma-separated hosts the checks may send to; any by default,
                           except cloud metadata hosts, which must be listed
  INSOMNIUM_VAR_<name>     sets <name> in the environment, for secrets
  INSOMNIUM_USER_<ROLE>_VAR_<name>  with --matrix, sets <name> in the environments of
                           that role's test users: the role in upper case, with _
                           for any other character than a letter or a digit
  INSOMNIUM_VALIDATE_SSL   false to skip certificate validation
  INSOMNIUM_ALLOWED_ENV    environment variables templates may read with {% env 'NAME' %}:
                           comma-separated names, or prefixes ending in *; none by default
  INSOMNIUM_ALLOWED_SECRETS secret-manager secrets templates may read, or prefixes
                           ending in *; none by default
${GIT_USAGE}`;

const NOT_WITH_MATRIX = ['--env', '--as', '--as-lower', '--rate-limit-requests', '--fail-on', '--ignore', '--baseline', '--sarif'];

export const parseSecurityConfig = (argv: string[], env: Record<string, string | undefined>): SecurityConfig => {
  const config: SecurityConfig = {
    ...emptySources(env),
    allowed: false,
    failOn: 'high',
    ignore: [],
    ...sendingEnvironment(env),
  };

  const given = new Set<string>();
  for (let index = 0; index < argv.length; index++) {
    const option = argv[index];
    given.add(option);
    const value = () => {
      const next = argv[++index];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`${option} needs a value`);
      }
      return next;
    };
    if (takeSourceOption(config, option, value)) {
      continue;
    }
    switch (option) {
      case ALLOW_FLAG:
        config.allowed = true;
        break;
      case '--matrix':
        config.matrix = true;
        break;
      case '--env':
        config.environment = value();
        break;
      case '--as':
        config.otherEnvironment = value();
        break;
      case '--as-lower':
        config.lowerEnvironment = value();
        break;
      case '--rate-limit-requests': {
        const count = Number(value());
        if (!Number.isInteger(count) || count < 0 || count > RATE_LIMIT_MOST) {
          throw new Error(`${option} must be a whole number from 0 to ${RATE_LIMIT_MOST}`);
        }
        config.rateLimitRequests = count;
        break;
      }
      case '--folder':
        config.folder = value();
        break;
      case '--fail-on': {
        const level = value().toLowerCase();
        if (level !== 'none' && !SEVERITIES.includes(level as AuditSeverity)) {
          throw new Error(`${option} must be one of high, medium, low, info or none`);
        }
        config.failOn = level as FailOn;
        break;
      }
      case '--ignore': {
        const ids = value().split(',').map(id => id.trim()).filter(Boolean);
        const unknown = ids.filter(id => !(id in SECURITY_RULES));
        if (unknown.length) {
          throw new Error(`${option}: no rule named ${unknown.join(', ')}. The rules are: ${Object.keys(SECURITY_RULES).join(', ')}`);
        }
        config.ignore.push(...ids);
        break;
      }
      case '--baseline':
        config.baseline = value();
        break;
      case '--markdown':
        config.markdown = value();
        break;
      case '--html':
        config.html = value();
        break;
      case '--json':
        config.json = value();
        break;
      case '--sarif':
        config.sarif = value();
        break;
      default:
        throw new Error(`Unknown option ${option}`);
    }
  }

  // refused, rather than ignored: the matrix has its own users, and its own reasons to fail
  const unused = config.matrix ? NOT_WITH_MATRIX.filter(option => given.has(option)) : [];
  if (unused.length) {
    throw new Error(`--matrix can't be used with ${unused.join(', ')}`);
  }
  requireSources(config);
  // the go-ahead: asked for by name, since there's nobody to ask
  if (!config.allowed) {
    throw new Error(`The security checks send requests made to find what an API lets through. Pass ${ALLOW_FLAG} to say you're allowed to test it.`);
  }
  return config;
};

// the other user's environment, by name, of each collection that has one: a
// collection's requests are never sent with another collection's credentials
export async function findOtherEnvironments(workspaces: Workspace[], name: string, option = '--as') {
  const names = new Set<string>();
  const found = new Map<string, string>();
  for (const workspace of workspaces) {
    const base = await models.environment.getOrCreateForParentId(workspace._id);
    for (const environment of await models.environment.findByParentId(base._id)) {
      if (environment.name === name && !found.has(workspace._id)) {
        found.set(workspace._id, environment._id);
      }
      names.add(environment.name);
    }
  }
  if (found.size) {
    return found;
  }
  throw new Error(`No environment named '${name}' for ${option}. The collections have: ${[...names].join(', ') || 'no sub environments'}`);
}

// the requests that should have been tested and couldn't be: a host that isn't
// allowed, a script that failed. A run with any of these hasn't checked what
// it was asked to, whatever it found in the rest
export const untested = (summary: SecurityRunSummary) => summary.items.filter(({ failed }) => failed).length;

// whether a run fails: a finding as severe as --fail-on, or a request it couldn't test
// (against a baseline, a finding that is new)
const severe = (summary: SecurityRunSummary, failOn: FailOn, baseline?: BaselineComparison) =>
  failOn !== 'none' && SEVERITIES.slice(0, SEVERITIES.indexOf(failOn) + 1).some(severity => (baseline ? baseline.fresh : summary.findings)[severity] > 0);

export const failsRun = (summary: SecurityRunSummary, failOn: FailOn, baseline?: BaselineComparison) =>
  untested(summary) > 0 || severe(summary, failOn, baseline);

// The run's console output: a request as it finishes, with what was found, and a summary
export const formatItem = (item: SecurityRunItem) => {
  const name = [...item.folders, item.name].join(' / ');
  const mark = item.failed ? '!' : item.outcome === 'skipped' ? '-' : item.findings.length ? '✗' : '✓';
  const lines = [`  ${mark} ${name}${item.restricted ? ' (some users only)' : ''}  ${item.method} ${item.url}`];
  if (item.note) {
    lines.push(`      ${item.note}`);
  }
  for (const finding of item.findings) {
    lines.push(`      ${finding.severity.toUpperCase().padEnd(6)} ${finding.title}${finding.evidence ? ` (${finding.evidence})` : ''}  [${finding.id}]${finding.known ? '  known' : ''}`);
  }
  return lines.join('\n');
};

// the requests against the spec: the operations the run didn't reach
export const formatInventory = ({ operations, uncovered }: NonNullable<SecurityRunSummary['inventory']>) => uncovered.length
  ? [`Against the spec: ${uncovered.length} of ${operations} ${operations === 1 ? 'operation' : 'operations'} ${uncovered.length === 1 ? "has no request, so it wasn't" : "have no request, so they weren't"} checked`, ...uncovered.map(operation => `  - ${operation}`)].join('\n')
  : `Against the spec: each of its ${operations} ${operations === 1 ? 'operation has' : 'operations has'} a request`;

// the run against the baseline: how many findings are new, and what's gone
export const formatBaseline = ({ known, fresh, fixed, unchecked }: BaselineComparison) => {
  const added = SEVERITIES.reduce((sum, severity) => sum + fresh[severity], 0);
  const listed = (entries: BaselineEntry[]) => entries.map(({ title, evidence, request, id }) => `  - ${request}: ${title}${evidence ? ` (${evidence})` : ''}  [${id}]`);
  return [
    `Against the baseline: ${added} new, ${known} known${fixed.length ? `, ${fixed.length} no longer found` : ''}${unchecked.length ? `, ${unchecked.length} not checked this time` : ''}`,
    ...(fixed.length ? ['  No longer found:', ...listed(fixed)] : []),
    ...(unchecked.length ? ['  Not checked this time, so they may still be there:', ...listed(unchecked)] : []),
  ].join('\n');
};

export const formatSecuritySummary = (summary: SecurityRunSummary, failOn: FailOn, baseline?: BaselineComparison) => {
  const found = SEVERITIES.filter(severity => summary.findings[severity]).map(severity => `${summary.findings[severity]} ${severity}`).join(', ') || 'nothing found';
  const tested = summary.items.filter(({ outcome }) => outcome === 'tested').length;
  const missed = untested(summary);
  const fails = severe(summary, failOn, baseline);
  const what = baseline ? 'new finding' : 'finding';
  return [
    `${summary.items.length} ${summary.items.length === 1 ? 'request' : 'requests'}, ${tested} tested${missed ? `, ${missed} could not be tested` : ''} · ${found} · ${summary.requests} sent`,
    ...(missed ? [`Failed: ${missed} ${missed === 1 ? 'request' : 'requests'} could not be tested`] : []),
    ...(summary.restrictedUntried ? [`${summary.restrictedUntried} ${summary.restrictedUntried === 1 ? 'request marked as only for some API users was' : 'requests marked as only for some API users were'} not tried with less privilege: pass --as-lower`] : []),
    ...(baseline ? [formatBaseline(baseline)] : []),
    fails ? `Failed: a ${what} is ${failOn} or worse (--fail-on ${failOn})` : failOn === 'none' ? 'Not failing on findings (--fail-on none)' : `Nothing ${baseline ? 'new is ' : ''}${failOn} or worse`,
    'A request with nothing found had none of these problems this once; that does not show the API is secure.',
  ].join('\n');
};

// ---- --matrix ----

const USER_PREFIX = 'INSOMNIUM_USER_';
const roleKey = (role: string) => `${USER_PREFIX}${role.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_VAR_`;

// Each user's own variables, from the environment, into its environment. One
// that no role takes stops the run, as the user would be sent without it
export async function applyUserVariables(users: MatrixUser[], env: Record<string, string | undefined>) {
  const given = Object.entries(env).filter((entry): entry is [string, string] => entry[0].startsWith(USER_PREFIX) && entry[1] !== undefined);
  const roles = [...new Set(users.map(({ role }) => role))];
  for (const [variable] of given) {
    const taking = roles.filter(role => variable.startsWith(roleKey(role)) && variable.length > roleKey(role).length);
    if (taking.length !== 1) {
      throw new Error(taking.length
        ? `${variable} is for more than one role: ${taking.join(', ')}. Give them names that differ by a letter or a digit`
        : `${variable} is for no test user. The roles are: ${roles.map(role => `${role} (${roleKey(role)}<name>)`).join(', ')}`);
    }
  }
  for (const { environmentId, role } of users) {
    const set = Object.fromEntries(given.filter(([variable]) => variable.startsWith(roleKey(role))).map(([variable, value]) => [variable.slice(roleKey(role).length), value]));
    const environment = Object.keys(set).length ? await models.environment.getById(environmentId) : null;
    if (environment) {
      await changeEnvironmentData(environment, { set });
    }
  }
}

// a mismatch, an expectation that wasn't settled, a user that couldn't be
// tested, a role nobody has (it may have been renamed) or a run that stopped:
// none of these is a pass
export const failsMatrix = ({ counts, untestable, stopped, rolesWithoutUser }: AccessMatrixSummary) =>
  counts.unexpected > 0 || counts.unsettled > 0 || untestable.length > 0 || rolesWithoutUser.length > 0 || Boolean(stopped);

const rowName = ({ folders, name }: MatrixRow) => [...folders, name].join(' / ');

export const formatMatrix = (summary: AccessMatrixSummary) => {
  const { rows, columns, cells, counts, untestable, answered, stopped, rolesWithoutUser } = summary;
  const nameOf = ({ key, name, role }: { key: string; name: string; role: string }) => key === SIGNED_OUT_ROLE ? name : `${name} (${role})`;
  const lines = rows.flatMap((row, index) => [
    `  ${rowName(row)}  ${row.method} ${row.url}`,
    ...(row.notSent ? [`      ${row.notSent}`] : columns.map((column, at) => `      ${describeCell(cells[index][at])}  ${nameOf(column)}`)),
  ]);
  const notable = notableCells(summary);
  if (notable.length) {
    lines.push('', 'What to look at:', ...notable.map(({ row, column, cell }) => `  - ${rowName(row)}, ${nameOf(column)}: ${noteOf(cell)}`));
  }
  lines.push('', ...untestable.map(user => `Could not be tested: ${nameOf(user)}. ${noteOf(user)}`));
  if (rolesWithoutUser.length) {
    lines.push(`Not tested: ${rolesWithoutUser.join(', ')} (the requests expect something of ${rolesWithoutUser.length === 1 ? 'this role' : 'these roles'}, and no test user has ${rolesWithoutUser.length === 1 ? 'it' : 'them'})`);
  }
  if (stopped) {
    lines.push(stopped);
  }
  lines.push(
    `${counts.unexpected} not as expected, ${counts.expected} as expected, ${counts.unclear} unclear, ${counts.untested} not tested · ${answered} answered`,
    failsMatrix(summary)
      ? `Failed: ${[counts.unexpected && `${counts.unexpected} not as expected`, counts.unsettled && `${counts.unsettled} with an expectation not settled`, untestable.length && `${untestable.length} ${untestable.length === 1 ? 'user' : 'users'} not tested`, rolesWithoutUser.length && `${rolesWithoutUser.length} ${rolesWithoutUser.length === 1 ? 'role' : 'roles'} with no test user`, stopped && 'stopped early'].filter(Boolean).join(', ')}`
      : 'Every expectation held, this once; that does not show the API is secure.',
  );
  return lines.join('\n');
};
