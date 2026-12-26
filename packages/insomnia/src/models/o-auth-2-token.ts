import { database as db } from '../common/database';
import type { BaseModel } from './index';

export type OAuth2Token = BaseModel & BaseOAuth2Token;

export const name = 'OAuth 2.0 Token';

export const type = 'OAuth2Token';

export const prefix = 'oa2';

export const canDuplicate = false;

export const canSync = false;

export interface BaseOAuth2Token {
  refreshToken: string;
  accessToken: string;
  identityToken: string;
  expiresAt: number | null;
  // Should be Date.now() if valid
  // Debug
  xResponseId: string | null;
  xError: string | null;
  // Error handling
  error: string;
  errorDescription: string;
  errorUri: string;
  // the token endpoint and client it came from (a refresh goes only there)
  accessTokenUrl: string;
  clientId: string;
  // those and the rest of what it was given for, hashed (o-auth-2/token-source.ts)
  source: string;
}

export const isOAuth2Token = (model: Pick<BaseModel, 'type'>): model is OAuth2Token => (
  model.type === type
);

export function init(): BaseOAuth2Token {
  return {
    refreshToken: '',
    accessToken: '',
    identityToken: '',
    expiresAt: null,
    // Should be Date.now() if valid
    // Debug
    xResponseId: null,
    xError: null,
    // Error handling
    error: '',
    errorDescription: '',
    errorUri: '',
    accessTokenUrl: '',
    clientId: '',
    source: '',
  };
}

export function migrate(doc: OAuth2Token) {
  return doc;
}

export function create(patch: Partial<OAuth2Token> = {}) {
  if (!patch.parentId) {
    throw new Error(`New OAuth2Token missing \`parentId\` ${JSON.stringify(patch)}`);
  }

  return db.docCreate<OAuth2Token>(type, patch);
}

export function update(token: OAuth2Token, patch: Partial<OAuth2Token>) {
  return db.docUpdate(token, patch);
}

export function remove(token: OAuth2Token) {
  return db.remove(token);
}

// the last one given: a request has a token for each place it asks (its environments')
export function getByParentId(parentId: string) {
  return db.getMostRecentlyModified<OAuth2Token>(type, { parentId });
}

export async function findByParentId(parentId: string) {
  return (await db.find<OAuth2Token>(type, { parentId })).sort((a, b) => b.modified - a.modified);
}

export async function getOrCreateBySource(parentId: string, { source, ...patch }: Pick<OAuth2Token, 'accessTokenUrl' | 'clientId' | 'source'>) {
  return db.getOrCreateChild<OAuth2Token>(type, parentId, patch, { source });
}

export function all() {
  return db.all<OAuth2Token>(type);
}
