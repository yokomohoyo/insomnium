// A check every outgoing HTTP and gRPC request has to pass, set only by the
// headless server (src/server) to its host allowlist. The app sets none.
type RequestPolicy = (url: string) => void;

let policy: RequestPolicy | null = null;

export const setRequestPolicy = (check: RequestPolicy | null) => {
  policy = check;
};

// throws when the policy refuses the url; a unix socket comes as unix:<path>
export const checkRequestPolicy = (url: string) => policy?.(url);

export const hasRequestPolicy = () => policy !== null;

// For a gRPC target, the scheme taken off: gRPC takes all of it for the name to
// look up, where a URL's host ends sooner
export const checkGrpcPolicy = (target: string, enableTls: boolean) => {
  // (a socket's path has slashes, but an @ would make the start of it a user)
  const odd = target.startsWith('unix:') ? /[@\\]/ : /[/?#@\\]/;
  if (hasRequestPolicy() && odd.test(target)) {
    throw new Error("Refusing to connect: a gRPC server's address here is only its host and port");
  }
  checkRequestPolicy(`${enableTls ? 'https' : 'http'}://${target}`);
};
