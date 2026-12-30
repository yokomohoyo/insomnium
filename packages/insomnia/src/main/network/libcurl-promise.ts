// NOTE: this file should not be imported by electron renderer because node-libcurl is not-context-aware
// Related issue https://github.com/JCMais/node-libcurl/issues/155
import { guard } from '../../utils/guard';
guard(process.type !== 'renderer', 'Native abstractions for Nodejs module unavailable in renderer');

import { env as processEnv } from 'node:process';

import { Curl, CurlAuth, CurlCode, CurlFeature, CurlHttpVersion, CurlInfoDebug, CurlNetrc, CurlPreReqFunc } from '@getinsomnia/node-libcurl';
import electron from 'electron';
import fs from 'fs';
import path from 'path';
import type { Readable, Writable } from 'stream';
import { parse as urlParse } from 'url';
import { v4 as uuidv4 } from 'uuid';

import { version } from '../../../package.json';
import { AUTH_AWS_IAM, AUTH_DIGEST, AUTH_NETRC, AUTH_NTLM, CONTENT_TYPE_FORM_DATA } from '../../common/constants';
import { describeByteSize, hasAuthHeader } from '../../common/misc';
import type { Visualization } from '../../common/visualizer';
import type { ClientCertificate } from '../../models/client-certificate';
import { getAuthStrategies, type RequestHeader } from '../../models/request';
import type { ResponseHeader, ResponseTimings } from '../../models/response';
import type { AssertionResult } from '../../network/assertions';
import { isMetadataAddress } from '../../network/metadata-hosts';
import { getCaBundle } from './ca-bundle';
import { buildMultipart } from './multipart';
import { parseHeaderStrings } from './parse-header-strings';
import { describeProxy, proxyFor } from './proxy';
import { parseRequestBody } from './request-body';
export interface CurlRequestOptions {
  requestId: string; // for cancellation
  req: RequestUsedHere;
  finalUrl: string;
  settings: SettingsUsedHere;
  certificates: ClientCertificate[];
  caCertficatePath: string | null;
  socketPath?: string;
  // no connection to a cloud metadata address (network/metadata-hosts.ts)
  refuseMetadata?: boolean;
}
interface RequestUsedHere {
  headers: any;
  method: string;
  body: { mimeType?: string | null };
  authentication: Record<string, any>;
  settingFollowRedirects: 'global' | 'on' | 'off';
  // per-request overrides; streams don't carry them
  settingTimeout?: number | null;
  settingValidateSSL?: 'global' | 'on' | 'off';
  settingHttpVersion?: string;
  settingRebuildPath: boolean;
  settingSendCookies: boolean;
  url: string;
  cookieJar: any;
  cookies: { name: string; value: string }[];
  suppressUserAgent: boolean;
  // on a connection of its own, closed after it: libcurl sends a request again
  // by itself when a connection it reuses was dropped, and one behind a load
  // balancer leads to the same server each time
  freshConnection?: boolean;
}
interface SettingsUsedHere {
  preferredHttpVersion: string;
  maxRedirects: number;
  proxyEnabled: boolean;
  timeout: number;
  validateSSL: boolean;
  useSystemCertificates: boolean;
  legacyTls: boolean;
  followRedirects: boolean;
  maxTimelineDataSizeKB: number;
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
  useSystemProxy?: boolean;
}

export interface ResponseTimelineEntry {
  name: keyof typeof CurlInfoDebug;
  timestamp: number;
  value: string;
}

export interface CurlRequestOutput {
  patch: ResponsePatch;
  debugTimeline: ResponseTimelineEntry[];
  headerResults: HeaderResult[];
  responseBodyPath?: string;
}

const getTimings = (curl: Curl): ResponseTimings | undefined => {
  try {
    const ms = (info: Parameters<Curl['getInfo']>[0]) => Math.max(0, Number(curl.getInfo(info)) || 0) * 1000;
    return {
      dns: ms(Curl.info.NAMELOOKUP_TIME),
      connect: ms(Curl.info.CONNECT_TIME),
      tls: ms(Curl.info.APPCONNECT_TIME),
      firstByte: ms(Curl.info.STARTTRANSFER_TIME),
    };
  } catch (err) {
    return undefined;
  }
};

export interface ResponsePatch {
  bodyCompression?: 'zip' | null;
  bodyPath?: string;
  bytesContent?: number;
  bytesRead?: number;
  contentType?: string;
  elapsedTime: number;
  timings?: ResponseTimings;
  environmentId?: string | null;
  error?: string;
  headers?: ResponseHeader[];
  httpVersion?: string;
  message?: string;
  parentId?: string;
  settingSendCookies?: boolean;
  settingStoreCookies?: boolean;
  statusCode?: number;
  statusMessage?: string;
  timelinePath?: string;
  url?: string;
  assertionResults?: AssertionResult[];
  scriptLogs?: { level: string; message: string }[];
  visualization?: Visualization;
}
const getDataDirectory = () => processEnv.INSOMNIA_DATA_PATH || electron.app.getPath('userData');

// NOTE: this is a dictionary of functions to close open listeners
// (a set for each request: a load test has several of the one in flight)
const cancelCurlRequestHandlers = new Map<string, Set<() => void>>();
export const cancelCurlRequest = (id: string) => [...cancelCurlRequestHandlers.get(id) || []].forEach(cancel => cancel());
const noHeaders = (): HeaderResult[] => [{ version: '', code: 0, reason: '', headers: [] }];
export const curlRequest = (options: CurlRequestOptions) => new Promise<CurlRequestOutput>(async resolve => {
  let cancelled = false;
  // closes what's open, once there is something
  let closeAll = () => {};
  // the file the request's body is read from, closed once, however it ends
  let closeBody = () => {};
  const handlers = cancelCurlRequestHandlers.get(options.requestId) || new Set();
  cancelCurlRequestHandlers.set(options.requestId, handlers);
  // it can be cancelled until it's over: while it's still being set up, too
  const isOver = () => {
    handlers.delete(cancel);
    if (!handlers.size && cancelCurlRequestHandlers.get(options.requestId) === handlers) {
      cancelCurlRequestHandlers.delete(options.requestId);
    }
  };
  const cancel = () => {
    cancelled = true;
    isOver();
    closeAll();
    resolve({ patch: { statusMessage: 'Cancelled', error: 'Request was cancelled', elapsedTime: 0 }, debugTimeline: [], headerResults: noHeaders() });
  };
  handlers.add(cancel);
  try {
    const responsesDir = path.join(getDataDirectory(), 'responses');
    fs.mkdirSync(responsesDir, { recursive: true });

    const responseBodyPath = path.join(responsesDir, uuidv4() + '.response');

    const { req, finalUrl, settings, certificates, caCertficatePath, socketPath, refuseMetadata } = options;
    const caCert = await getCaBundle(caCertficatePath, settings.useSystemCertificates);
    const systemProxy = !settings.proxyEnabled && settings.useSystemProxy ? await proxyFor(finalUrl, settings) : null;

    if (cancelled) {
      return;
    }
    const { curl, debugTimeline, refusedAddress } = createConfiguredCurlInstance({
      req,
      finalUrl,
      settings,
      caCert,
      certificates,
      socketPath,
      systemProxy,
      refuseMetadata,
    });
    closeAll = () => {
      curl.close();
      closeBody();
    };
    const { method, body } = req;
    setCurlMethod(curl, method);

    const requestBodyPath = await parseRequestBodyPath(body);
    if (cancelled) {
      closeReadFunction(body.mimeType === CONTENT_TYPE_FORM_DATA, undefined, requestBodyPath);
      return;
    }
    const requestBody = parseRequestBody({ body, method });
    const isMultipart = body.mimeType === CONTENT_TYPE_FORM_DATA && requestBodyPath;
    let requestFileDescriptor: number | undefined;
    closeBody = () => {
      closeBody = () => {};
      closeReadFunction(Boolean(isMultipart), requestFileDescriptor, requestBodyPath);
    };
    const { authentication } = req;
    const authStrategies = getAuthStrategies(authentication).filter(s => !s.disabled);
    if (requestBodyPath) {
      // AWS IAM file upload not supported
      guard(!authStrategies.some(s => s.type === AUTH_AWS_IAM), 'AWS authentication not supported for provided body type');
      const { size: contentLength } = fs.statSync(requestBodyPath);
      curl.setOpt(Curl.option.INFILESIZE_LARGE, contentLength);
      curl.setOpt(Curl.option.UPLOAD, 1);
      // We need this, otherwise curl will send it as a POST
      curl.setOpt(Curl.option.CUSTOMREQUEST, method);
      // read file into request and close file descriptor
      requestFileDescriptor = fs.openSync(requestBodyPath, 'r');
      curl.setOpt(Curl.option.READDATA, requestFileDescriptor);
      curl.on('end', () => closeBody());
      curl.on('error', () => closeBody());
    } else if (requestBody !== undefined) {
      curl.setOpt(Curl.option.POSTFIELDS, requestBody);
    }

    const headerStrings = parseHeaderStrings({ req, requestBody, requestBodyPath, finalUrl });
    curl.setOpt(Curl.option.HTTPHEADER, headerStrings);

    // Create instance and handlers, poke value options in, set up write and debug callbacks, listen for events
    const responseBodyWriteStream = fs.createWriteStream(responseBodyPath);
    // such as a full disk: the send ends there, and says so
    let writeError: Error | undefined;
    responseBodyWriteStream.on('error', err => {
      writeError = err;
    });
    closeAll = () => {
      curl.close();
      closeBody();
      // the part of the body that came isn't kept
      responseBodyWriteStream.once('close', () => fs.promises.rm(responseBodyPath, { force: true }).catch(() => undefined));
      responseBodyWriteStream.end();
    };
    curl.on('end', isOver);
    curl.on('error', isOver);

    // set up response writer
    let responseBodyBytes = 0;
    curl.setOpt(Curl.option.WRITEFUNCTION, buffer => {
      if (writeError) {
        return 0;
      }
      responseBodyBytes += buffer.length;
      responseBodyWriteStream.write(buffer);
      return buffer.length;
    });

    curl.setOpt(Curl.option.DEBUGFUNCTION, (infoType, buffer) => {
      const isSSLData = infoType === CurlInfoDebug.SslDataIn || infoType === CurlInfoDebug.SslDataOut;
      const isEmpty = buffer.length === 0;
      // Don't show cookie setting because this will display every domain in the jar
      const isAddCookie = infoType === CurlInfoDebug.Text && buffer.toString('utf8').indexOf('Added cookie') === 0;
      if (isSSLData || isEmpty || isAddCookie) {
        return 0;
      }

      // NOTE: resolves "Text" from CurlInfoDebug[CurlInfoDebug.Text]
      let name = CurlInfoDebug[infoType] as keyof typeof CurlInfoDebug;
      let timelineMessage;
      const isRequestData = infoType === CurlInfoDebug.DataOut;
      if (isRequestData) {
        // Ignore large post data messages
        const isLessThan10KB = buffer.length / 1024 < (settings.maxTimelineDataSizeKB || 1);
        timelineMessage = isLessThan10KB ? buffer.toString('utf8') : `(${describeByteSize(buffer.length)} hidden)`;
      }
      const isResponseData = infoType === CurlInfoDebug.DataIn;
      if (isResponseData) {
        timelineMessage = `Received ${describeByteSize(buffer.length)} chunk`;
        name = 'Text';
      }
      const value = timelineMessage || buffer.toString('utf8');
      debugTimeline.push({ name, value, timestamp: Date.now() });
      return 0;
    });
    // returns "rawHeaders" string in a buffer, rather than HeaderInfo[] type which is an object with deduped keys
    // this provides support for multiple set-cookies and duplicated headers
    curl.enable(CurlFeature.Raw);
    // NOTE: legacy write end callback
    curl.on('end', () => responseBodyWriteStream.end());
    curl.on('end', async (_1: any, _2: any, rawHeaders: Buffer) => {
      const timings = getTimings(curl);
      const patch = {
        bytesContent: responseBodyBytes,
        bytesRead: curl.getInfo(Curl.info.SIZE_DOWNLOAD) as number,
        elapsedTime: curl.getInfo(Curl.info.TOTAL_TIME) as number * 1000,
        ...(timings ? { timings } : {}),
        url: curl.getInfo(Curl.info.EFFECTIVE_URL) as string,
      };
      curl.close();
      await waitForStreamToFinish(responseBodyWriteStream);
      if (writeError) {
        await fs.promises.rm(responseBodyPath, { force: true }).catch(() => undefined);
        resolve({ patch: { statusMessage: 'Error', error: `The response could not be saved: ${writeError.message}`, elapsedTime: patch.elapsedTime }, debugTimeline, headerResults: noHeaders() });
        return;
      }

      const headerResults = _parseHeaders(rawHeaders);
      resolve({ patch, debugTimeline, headerResults, responseBodyPath });
    });
    // NOTE: legacy write end callback
    curl.on('error', () => responseBodyWriteStream.end());
    curl.on('error', async (err, code) => {
      const elapsedTime = curl.getInfo(Curl.info.TOTAL_TIME) as number * 1000;
      curl.close();
      await waitForStreamToFinish(responseBodyWriteStream);
      // a failed send has no body to keep
      await fs.promises.rm(responseBodyPath, { force: true }).catch(() => undefined);

      let error = err + '';
      let statusMessage = 'Error';

      if (code === CurlCode.CURLE_ABORTED_BY_CALLBACK && refusedAddress()) {
        error = `Refusing to connect to ${refusedAddress()}: cloud metadata addresses are blocked`;
      } else if (code === CurlCode.CURLE_ABORTED_BY_CALLBACK) {
        error = 'Request aborted';
        statusMessage = 'Abort';
      }
      if (writeError) {
        error = `The response could not be saved: ${writeError.message}`;
      }
      const patch = {
        statusMessage,
        error: error || 'Something went wrong',
        elapsedTime,
      };

      // NOTE: legacy, default headerResults
      resolve({ patch, debugTimeline, headerResults: noHeaders() });
    });
    curl.perform();
  } catch (error) {
    console.error(error);
    if (!cancelled) {
      isOver();
      closeAll();
    }
    const patch = {
      statusMessage: 'Error',
      error: error.message || 'Something went wrong',
      elapsedTime: 0,
    };
    resolve({ patch, debugTimeline: [], headerResults: noHeaders() });
  }
});

export const createConfiguredCurlInstance = ({
  req,
  finalUrl,
  settings,
  caCert,
  certificates,
  socketPath,
  systemProxy,
  refuseMetadata = false,
}: {
  req: RequestUsedHere;
  finalUrl: string;
  settings: SettingsUsedHere;
  certificates: ClientCertificate[];
  caCert: string;
  socketPath?: string;
  // the system's proxy, resolved by the caller when that setting's on
  systemProxy?: string | null;
  refuseMetadata?: boolean;
}) => {
  const debugTimeline: ResponseTimelineEntry[] = [];
  const curl = new Curl();
  curl.setOpt(Curl.option.URL, finalUrl);
  if (req.freshConnection) {
    curl.setOpt(Curl.option.FRESH_CONNECT, true);
    curl.setOpt(Curl.option.FORBID_REUSE, true);
  }
  // each connection's address, before anything is sent on it: so neither a
  // name that resolves there nor a redirect reaches a cloud metadata address
  let refusedAddress: string | undefined;
  if (refuseMetadata) {
    curl.setOpt('PREREQFUNCTION', (primaryIp: string) => {
      if (!isMetadataAddress(primaryIp)) {
        return CurlPreReqFunc.Ok;
      }
      refusedAddress = primaryIp;
      debugTimeline.push({ value: `Refusing to connect to ${primaryIp}: cloud metadata addresses are blocked`, name: 'Text', timestamp: Date.now() });
      return CurlPreReqFunc.Abort;
    });
  }
  if (socketPath) {
    curl.setOpt(Curl.option.UNIX_SOCKET_PATH, socketPath);
  }
  // HTTP(S) only, for the request and any redirect: curl's other protocols
  // (file, ftp, gopher, smb, ...) would give requests local file access.
  curl.setOpt(Curl.option.PROTOCOLS_STR, 'http,https');
  curl.setOpt(Curl.option.REDIR_PROTOCOLS_STR, 'http,https');
  // opt-in: weakens TLS for every connection this handle makes
  if (settings.legacyTls) {
    curl.setLegacyTls(true);
  }

  curl.setOpt(Curl.option.VERBOSE, true); // Set all the basic options
  curl.setOpt(Curl.option.NOPROGRESS, true); // True so debug function works
  curl.setOpt(Curl.option.ACCEPT_ENCODING, ''); // True so curl doesn't print progress
  // attempt to read CA Certificate PEM from disk, fallback to root certificates
  curl.setOpt(Curl.option.CAINFO_BLOB, caCert);
  certificates.forEach(validCert => {
    const { passphrase, cert, key, pfx } = validCert;
    if (cert) {
      curl.setOpt(Curl.option.SSLCERT, cert);
      curl.setOpt(Curl.option.SSLCERTTYPE, 'PEM');
      debugTimeline.push({ value: 'Adding SSL PEM certificate', name: 'Text', timestamp: Date.now() });
    }
    if (pfx) {
      curl.setOpt(Curl.option.SSLCERT, pfx);
      curl.setOpt(Curl.option.SSLCERTTYPE, 'P12');
      debugTimeline.push({ value: 'Adding SSL P12 certificate', name: 'Text', timestamp: Date.now() });
    }
    if (key) {
      curl.setOpt(Curl.option.SSLKEY, key);
      debugTimeline.push({ value: 'Adding SSL KEY certificate', name: 'Text', timestamp: Date.now() });
    }
    if (passphrase) {
      curl.setOpt(Curl.option.KEYPASSWD, passphrase);
    }
  });
  const hasOwnHttpVersion = req.settingHttpVersion && req.settingHttpVersion !== 'global';
  const httpVersion = getHttpVersion(hasOwnHttpVersion ? req.settingHttpVersion as string : settings.preferredHttpVersion);
  debugTimeline.push({ value: httpVersion.log, name: 'Text', timestamp: Date.now() });

  if (httpVersion.curlHttpVersion) {
    curl.setOpt(Curl.option.HTTP_VERSION, httpVersion.curlHttpVersion);
  }

  // Set maximum amount of redirects allowed
  // (-1 for no limit: libcurl's own default is 30)
  if (typeof settings.maxRedirects === 'number' && settings.maxRedirects !== 0) {
    curl.setOpt(Curl.option.MAXREDIRS, Math.max(settings.maxRedirects, -1));
  }

  if (!settings.proxyEnabled) {
    // the system's, when asked for; otherwise none, not even the environment's
    curl.setOpt(Curl.option.PROXY, systemProxy || '');
    if (systemProxy) {
      debugTimeline.push({ value: `Using the system proxy ${describeProxy(systemProxy)}`, name: 'Text', timestamp: Date.now() });
      curl.setOpt(Curl.option.PROXYAUTH, CurlAuth.Any);
    }
  } else {
    const { protocol } = urlParse(req.url);
    const { httpProxy, httpsProxy, noProxy } = settings;
    const proxyHost = protocol === 'https:' ? httpsProxy : httpProxy;
    const proxy = proxyHost ? setDefaultProtocol(proxyHost) : null;
    debugTimeline.push({ value: `Enable network proxy for ${protocol || ''}`, name: 'Text', timestamp: Date.now() });
    if (proxy) {
      curl.setOpt(Curl.option.PROXY, proxy);
      curl.setOpt(Curl.option.PROXYAUTH, CurlAuth.Any);
    }
    if (noProxy) {
      curl.setOpt(Curl.option.NOPROXY, noProxy);
    }
  }
  const timeout = typeof req.settingTimeout === 'number' ? req.settingTimeout : settings.timeout;
  if (timeout <= 0) {
    curl.setOpt(Curl.option.TIMEOUT_MS, 0);
  } else {
    curl.setOpt(Curl.option.TIMEOUT_MS, timeout);
    debugTimeline.push({ value: `Enable timeout of ${timeout}ms`, name: 'Text', timestamp: Date.now() });
  }
  const validateSSL = { on: true, off: false, global: settings.validateSSL }[req.settingValidateSSL || 'global'] ?? settings.validateSSL;
  if (!validateSSL) {
    curl.setOpt(Curl.option.SSL_VERIFYHOST, 0);
    curl.setOpt(Curl.option.SSL_VERIFYPEER, 0);
  }
  debugTimeline.push({ value: `${validateSSL ? 'Enable' : 'Disable'} SSL validation`, name: 'Text', timestamp: Date.now() });

  const followRedirects = {
    'off': false,
    'on': true,
    'global': settings.followRedirects,
  }[req.settingFollowRedirects] ?? true;

  // (none allowed: the redirect is the response, not an error)
  curl.setOpt(Curl.option.FOLLOWLOCATION, followRedirects && settings.maxRedirects !== 0);

  // Don't rebuild dot sequences in path
  if (!req.settingRebuildPath) {
    curl.setOpt(Curl.option.PATH_AS_IS, true);
  }

  if (req.settingSendCookies) {
    const { cookieJar, cookies } = req;
    curl.setOpt(Curl.option.COOKIEFILE, '');

    // (one option for them all: each time it's set replaces the last)
    if (cookies.length) {
      curl.setOpt(Curl.option.COOKIE, cookies.map(({ name, value }) => `${name}=${value}`).join('; '));
    }
    // set-cookies from previous redirects
    if (cookieJar.cookies.length) {
      debugTimeline.push({ value: `Enable cookie sending with jar of ${cookieJar.cookies.length} cookie${cookieJar.cookies.length !== 1 ? 's' : ''}`, name: 'Text', timestamp: Date.now() });
      for (const cookie of cookieJar.cookies) {
        const setCookie = [
          cookie.httpOnly ? `#HttpOnly_${cookie.domain}` : cookie.domain,
          cookie.hostOnly ? 'FALSE' : 'TRUE',
          cookie.path,
          cookie.secure ? 'TRUE' : 'FALSE',
          expiryOf(cookie.expires),
          cookie.key,
          cookie.value,
        ].join('\t');
        curl.setOpt(Curl.option.COOKIELIST, setCookie);
      }
    }
  }
  const { headers, authentication } = req;
  const authStrategies = getAuthStrategies(authentication).filter(s => !s.disabled);

  const userAgent: RequestHeader | null = headers.find((h: any) => h.name.toLowerCase() === 'user-agent') || null;
  const userAgentOrFallback = typeof userAgent?.value === 'string' ? userAgent?.value : 'insomnium/' + version;
  curl.setOpt(Curl.option.USERAGENT, userAgentOrFallback);
  if (req.suppressUserAgent) {
    curl.setOpt(Curl.option.USERAGENT, '');
  }

  // Curl-native auth: use the first enabled digest/ntlm/netrc strategy found.
  const digestOrNtlm = authStrategies.find(s => s.type === AUTH_DIGEST || s.type === AUTH_NTLM);
  if (!hasAuthHeader(headers) && digestOrNtlm) {
    curl.setOpt(Curl.option.HTTPAUTH, digestOrNtlm.type === AUTH_DIGEST ? CurlAuth.Digest : CurlAuth.Ntlm);
    curl.setOpt(Curl.option.USERNAME, digestOrNtlm.username || '');
    curl.setOpt(Curl.option.PASSWORD, digestOrNtlm.password || '');
  }
  if (authStrategies.some(s => s.type === AUTH_NETRC)) {
    curl.setOpt(Curl.option.NETRC, CurlNetrc.Required);
  }

  return { curl, debugTimeline, refusedAddress: () => refusedAddress };
};

// in seconds, 0 for a session's cookie. "Infinity" is how tough-cookie writes
// one that doesn't expire, and curl refuses a cookie whose expiry isn't a number
const expiryOf = (expires: unknown) => {
  const seconds = expires ? Math.round(new Date(expires as string).getTime() / 1000) : 0;
  return Number.isFinite(seconds) ? seconds : 0;
};

const closeReadFunction = (isMultipart: boolean, fd?: number, path?: string) => {
  if (fd) {
    fs.closeSync(fd);
  }
  // NOTE: multipart files are combined before sending, so this file is deleted after
  // alt implementation to send one part at a time https://github.com/JCMais/node-libcurl/blob/develop/examples/04-multi.js
  if (isMultipart && path) {
    fs.unlink(path, () => { });
  }
};

export interface HeaderResult {
  headers: ResponseHeader[];
  version: string;
  code: number;
  reason: string;
}
export function _parseHeaders(buffer: Buffer): HeaderResult[] {
  // split on two new lines (a CR alone ends no line: it's in a header's value)
  const blocks = buffer.toString('utf8').split(/\r?\n\r?\n/g).filter(block => !!block.trim());
  // a block without a status line is the trailers of the response before it
  const responses = blocks.reduce<string[]>((all, block) => {
    if (all.length && !/^\s*HTTP\//i.test(block)) {
      all[all.length - 1] += `\n${block}`;
    } else {
      all.push(block);
    }
    return all;
  }, []);
  return responses.map(redirect => {
    // split on one new line
    const [first, ...rest] = redirect.split(/\r?\n/g);
    // the space after the colon, and the value, may be left out
    const headers = rest.map(line => /^([^:]*)(?::[ \t]*([^]*))?$/.exec(line) || [line, line])
      .filter(([, name]) => !!name)
      .map(([, name, value = '']) => ({ name, value }));

    const [version, code, ...other] = first.split(/ +/g);
    return {
      version,
      code: parseInt(code, 10),
      reason: other.join(' '),
      headers,
    };
  });
}

// NOTE: legacy, suspicious, could be simplified
async function waitForStreamToFinish(stream: Readable | Writable) {
  return new Promise<void>(resolve => {
    // @ts-expect-error -- access of internal values that are intended to be private.  We should _not_ do this.
    if (stream._readableState?.finished || stream.destroyed) {
      return resolve();
    }

    // @ts-expect-error -- access of internal values that are intended to be private.  We should _not_ do this.
    if (stream._writableState?.finished) {
      return resolve();
    }

    stream.on('close', () => {
      resolve();
    });
    stream.on('error', () => {
      resolve();
    });
  });
}
// Only set CURLOPT_CUSTOMREQUEST if not HEAD or POST.
// See https://curl.haxx.se/libcurl/c/CURLOPT_CUSTOMREQUEST.html
export const setCurlMethod = (curl: Curl, method: string) => {
  if (method.toUpperCase() === 'HEAD') {
    // This is how you tell Curl to send a HEAD request
    curl.setOpt(Curl.option.NOBODY, 1);
  } else if (method.toUpperCase() === 'POST') {
    // This is how you tell Curl to send a POST request
    curl.setOpt(Curl.option.POST, 1);
  } else {
    // IMPORTANT: Only use CUSTOMREQUEST for all but HEAD and POST
    curl.setOpt(Curl.option.CUSTOMREQUEST, method);
  }
};
const parseRequestBodyPath = async (body: any) => {
  const isMultipartForm = body.mimeType === CONTENT_TYPE_FORM_DATA;
  if (!isMultipartForm) {
    return body.fileName;
  }
  const { filePath } = await buildMultipart(body.params || [],);
  return filePath;
};

export const getHttpVersion = (preferredHttpVersion: string) => {
  switch (preferredHttpVersion) {
    case 'V1_0':
      return { log: 'Using HTTP 1.0', curlHttpVersion: CurlHttpVersion.V1_0 };
    case 'V1_1':
      return { log: 'Using HTTP 1.1', curlHttpVersion: CurlHttpVersion.V1_1 };
    case 'V2PriorKnowledge':
      return { log: 'Using HTTP/2 PriorKnowledge', curlHttpVersion: CurlHttpVersion.V2PriorKnowledge };
    case 'V2_0':
      return { log: 'Using HTTP/2', curlHttpVersion: CurlHttpVersion.V2_0 };
    case 'v3':
      return { log: 'Using HTTP/3', curlHttpVersion: CurlHttpVersion.v3 };
    case 'default':
      return { log: 'Using default HTTP version' };
    default:
      return { log: `Unknown HTTP version specified ${preferredHttpVersion}` };
  }
};
const setDefaultProtocol = (url: string, defaultProto?: string) => {
  const trimmedUrl = url.trim();
  defaultProto = defaultProto || 'http:';

  // If no url, don't bother returning anything
  if (!trimmedUrl) {
    return '';
  }

  // Default the proto if it doesn't exist
  if (trimmedUrl.indexOf('://') === -1) {
    return `${defaultProto}//${trimmedUrl}`;
  }

  return trimmedUrl;
};
