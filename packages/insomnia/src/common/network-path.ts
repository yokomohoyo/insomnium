// Whether a path names another computer (\\host\share, or //host/share) or a
// Windows device (\\?\, \\.\). On Windows, just looking such a file up connects
// to that computer, with the user's sign-in.
export const isNetworkPath = (filePath: string) => /^[\\/]{2}/.test(filePath);
