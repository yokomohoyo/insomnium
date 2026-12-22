// A form body's names and values, or a query string's: + is a space, and what
// isn't encoded right is kept as it is
export const formParams = (text: string) => [...new URLSearchParams(text.trim())].map(([name, value]) => ({ name, value }));
