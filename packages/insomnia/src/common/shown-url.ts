// a URL without its user name and password, and without its query's values. By
// its text, so that one that can't be parsed (it starts with a variable) or
// decoded (caf%E9) loses them too
export const shownUrl = (url: string) => {
  const bare = url
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)?[^/?#]*@/i, '$1')
    .replace(/([?&#][^=&#]*=)[^&#]*/g, '$1…');
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
};
