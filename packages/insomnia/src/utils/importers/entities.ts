import type { ReportLeftOut } from './left-out';

export type UNKNOWN = any;

// an imported environment for the project's global base environment, such as
// Postman's globals (common/global-environments.ts)
export const GLOBAL_ENVIRONMENT_IMPORT_ID = '__GLOBAL_ENVIRONMENT_ID__';

export interface UNKNOWN_OBJ {
  [key: string]: UNKNOWN;
}

interface Comment {
  comment?: UNKNOWN;
}

type Variable = `{{ ${string} }}`;

export interface Authentication extends Comment {
  authorizationUrl?: string;
  accessTokenUrl?: string;
  clientId?: string;
  clientSecret?: Variable;
  scope?: string;
  type?: 'none' | 'apikey' | 'basic' | 'oauth1' | 'oauth2' | 'bearer' | 'digest' | 'ntlm' | 'iam' | 'netrc' | 'asap' | 'hawk' | 'sha1' | 'sha256';
  grantType?: 'authorization_code' | 'client_credentials' | 'password' | 'implicit' | 'refresh_token'
    | 'urn:ietf:params:oauth:grant-type:device_code'
    | 'urn:ietf:params:oauth:grant-type:jwt-bearer'
    | 'urn:ietf:params:oauth:grant-type:token-exchange';
  disabled?: boolean;
  username?: string;
  password?: string;
  prefix?: string;
  token?: string;
  addTo?: 'header' | 'queryParams' | 'cookie';
  key?: string;
  value?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
  region?: string;
  service?: string;
}

export interface Parameter extends Comment {
  name: string;
  value?: string;
  filename?: string;
  fileName?: string;
  disabled?: boolean;
  type?: 'file' | string;
  // a text field's own Content-Type
  multiline?: string;
}

export type Body =
  | string
  | {
      mimeType?: string;
      text?: string;
      params?: Parameter[];
      fileName?: string;
    };

interface Cookie {
  name: string;
  value: string;
}

export interface Header extends Comment {
  name: 'Cookie' | 'Content-Type' | string;
  disabled?: boolean;
  value: UNKNOWN;
}

export interface PostData {
  params?: Parameter[];
  mimeType?: string;
  text?: string;
}

interface QueryString extends Comment {
  name: string;
}

type ImportRequestType =
  | 'environment'
  | 'request'
  | 'request_group'
  | 'workspace';

export interface ImportRequest<T extends object = object> extends Comment {
  _id?: string;
  _type?: ImportRequestType;
  authentication?: Authentication;
  body?: Body;
  cookies?: Cookie[];
  environment?: UNKNOWN_OBJ;
  headers?: Header[];
  httpVersion?: string;
  method?: string;
  name?: string;
  data?: T;
  description?: string;
  parameters?: Parameter[];
  parentId?: string | null;
  postData?: PostData;
  variable?: UNKNOWN;
  queryString?: QueryString[];
  segmentParams?: Parameter[];
  url?: string;
  preRequestScript?: string;
  afterResponseScript?: string;
}

// (what it reports counts only when it doesn't return null: the file wasn't its format)
export type Converter<T extends object = object> = (
  rawData: string,
  report?: ReportLeftOut
) => ImportRequest<T>[] | Promise<ImportRequest<T>[] | null> | null;

export interface Importer {
  id: string;
  name: string;
  description: string;
  convert: Converter;
}
