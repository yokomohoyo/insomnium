import { getAuthStrategies } from '../models/request';

interface MayHaveFiles {
  body?: any;
  authentication?: any;
}

const paths = (values: unknown[]) => values.filter((file): file is string => typeof file === 'string' && file !== '');

/** The files a body sends: a file body's, and a multipart body's file fields' */
export const filesOfBody = (body: any): string[] => paths([
  body?.fileName,
  ...(Array.isArray(body?.params) ? body.params : []).map((param: any) => param?.fileName),
]);

/** The files of this computer a request (or a folder) names: its body's, and a service account's key */
export const filesOfRequest = ({ body, authentication }: MayHaveFiles): string[] => [
  ...filesOfBody(body),
  ...paths(getAuthStrategies(authentication).map(strategy => (strategy as any)?.saFilePath)),
];

/** The same request without them, and which they were */
export function withoutFiles<T extends object>(doc: T): { doc: T; files: string[] } {
  const { body, authentication } = doc as MayHaveFiles;
  const files = filesOfRequest({ body, authentication });
  if (!files.length) {
    return { doc, files };
  }
  const without = (value: any, key: string) => (value?.[key] ? { ...value, [key]: '' } : value);
  return {
    files,
    doc: {
      ...doc,
      ...(body ? { body: { ...without(body, 'fileName'), ...(Array.isArray(body.params) ? { params: body.params.map((param: any) => without(param, 'fileName')) } : {}) } } : {}),
      ...(authentication ? { authentication: getAuthStrategies(authentication).map(strategy => without(strategy, 'saFilePath')) } : {}),
    },
  };
}

// Whether a file's path can have variables in it: not in a send for an MCP
// client, which can change what they stand for (main/restricted-renders.ts)
let templatedPathsAllowed = () => true;
export const setTemplatedPathsAllowed = (allowed: () => boolean) => {
  templatedPathsAllowed = allowed;
};
export function assertFilesAllowed(request: MayHaveFiles) {
  if (!templatedPathsAllowed() && filesOfRequest(request).some(file => /\{[{%]/.test(file))) {
    throw new Error("The request sends a file whose path has variables in it, which an MCP client can't send: send it in the app, or choose the file there");
  }
}
