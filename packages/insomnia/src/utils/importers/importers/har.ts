import { asLiteralField } from '../../../templating/literal';
import { formParams } from '../../url/form-params';
import type { Body, Converter, ImportRequest, PostData, UNKNOWN } from '../entities';
import { reporter } from '../left-out';

export const id = 'har';
export const name = 'HAR 1.2';
export const description = 'Importer for HTTP Archive 1.2';

let requestCount = 1;

interface Entry {
  comment: UNKNOWN;
  request: ImportRequest;
}

interface HarRoot {
  log: {
    entries: Entry[];
  };
  httpVersion: UNKNOWN;
  method: UNKNOWN;
  url: UNKNOWN;
}

const extractRequests = (harRoot: HarRoot): ImportRequest[] => {
  const { log, httpVersion, method, url } = harRoot;

  if (!log && httpVersion && method && url) {
    // If there is not "log" property, try to use the root object if it looks like a request
    return [harRoot];
  }

  // an entry with no request has nothing to import
  return log.entries.filter(entry => entry?.request).map(({ comment, request }) => {
    if (comment && request && !request.comment) {
      // Preserve the entry comment for request name generation
      request.comment = comment;
    }
    return request;
  });
};

const removeComment = <T extends { comment?: UNKNOWN }>(obj: T) => {
  const { comment, ...newObject } = obj;
  return newObject;
};

const importPostData = (postData?: PostData): Body => {
  if (!postData) {
    return {};
  }

  const { params, mimeType = '', text = '' } = postData;

  if (/^application\/x-www-form-urlencoded/i.test(mimeType) && text) {
    // a form is sent from its params. The text is what was sent: Chrome writes
    // the params beside it still encoded
    return { mimeType: 'application/x-www-form-urlencoded', params: formParams(text) };
  } else if (params && params.length) {
    return {
      // without its charset, or a boundary, which is made anew on send
      mimeType: mimeType.split(';')[0].trim() || 'application/x-www-form-urlencoded',
      params: params.map(({ name, fileName, value = '' }) => ({
        name,
        ...(fileName ? { type: 'file', fileName } : { value }),
      })),
    };
  } else {
    return {
      mimeType,
      text,
    };
  }
};

const importRequest = (request: ImportRequest): ImportRequest => {
  // without HTTP/2's own, such as :authority, which aren't headers to send, and
  // the length of the body as it was recorded: it's worked out on send
  const headers = (request.headers ?? []).filter(({ name }) => !name.startsWith(':') && name.toLowerCase() !== 'content-length').map(removeComment);

  // Convert cookie value to header
  const existingCookieHeader = headers.find(
    header => header.name.toLowerCase() === 'cookie',
  );

  // a browser lists the cookies the header has too
  const sentCookies = String(existingCookieHeader?.value ?? '').split(';').map(cookie => cookie.trim());
  const cookieHeaderValue = (request.cookies ?? [])
    .map(({ name, value }) => `${name}=${value}`)
    .filter(cookie => !sentCookies.includes(cookie))
    .join('; ');

  if (cookieHeaderValue && existingCookieHeader) {
    // Has existing cookie header, so let's update it
    existingCookieHeader.value += `; ${cookieHeaderValue}`;
  } else if (cookieHeaderValue) {
    // No existing cookie header, so let's make a new one
    headers.push({
      name: 'Cookie',
      value: cookieHeaderValue,
    });
  }

  // the query is in the URL and in queryString: kept once, as parameters
  const [, base, query, hash] = (request.url ?? '').match(/^([^?#]*)(?:\?([^#]*))?(#.*)?$/s) ?? [];

  const count = requestCount++;
  return {
    _type: 'request',
    _id: `__REQ_${count}__`,
    name: request.comment || request.url || `HAR Import ${count}`,
    parentId: '__WORKSPACE_ID__',
    url: query ? `${base}${hash ?? ''}` : request.url,
    method: request.method?.toUpperCase(),
    body: importPostData(request.postData),
    parameters: query ? formParams(query) : (request.queryString ?? []).map(removeComment),
    headers: headers,
    // Authentication isn't part of HAR, but we should be able to sniff for things like Basic Authentication headers and pull out the auth info
    authentication: {},
  };
};

export const convert: Converter = (rawData, report) => {
  const leaveOut = reporter(report);
  requestCount = 1;

  try {
    const data = JSON.parse(rawData);
    const requests = extractRequests(data);
    requests.filter(({ url }) => /^wss?:/i.test(String(url)))
      .forEach(({ comment, url }) => leaveOut('WebSocket connection', comment || url, 'It comes in as an HTTP request: make a WebSocket request to open it'));
    // (recorded, so what looks like a template in one is text)
    return requests.map(importRequest).map(asLiteralField);
  } catch (error) {
    return null;
  }
};
