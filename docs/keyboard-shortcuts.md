# Keyboard shortcuts

Change any of these in **Preferences → Keyboard** (Ctrl+Shift+/, or ⌃⇧⌘/ on macOS): each one's menu adds another key combination or resets it, and **Reset all** puts them all back.

| Action | Windows and Linux | macOS |
|---|---|---|
| Send request | Ctrl+Enter, Ctrl+R, F5 | ⌘Enter, ⌘R, F5 |
| Send request (options) | Ctrl+Shift+Enter | ⇧⌘Enter |
| Switch requests, or find an action (quick switcher) | Ctrl+P | ⌘P |
| Show recent requests | Ctrl+Tab | ⌃Tab |
| Show recent requests (previous) | Ctrl+Shift+Tab | ⌃⇧Tab |
| Close tab | Ctrl+W | ⌘W |
| Reopen closed tab | Ctrl+Shift+T | ⇧⌘T |
| Next tab | Ctrl+PageDown | ⌥⌘→ |
| Previous tab | Ctrl+PageUp | ⌥⌘← |
| Move tab left | Ctrl+Shift+PageUp | ⌃⇧PageUp |
| Move tab right | Ctrl+Shift+PageDown | ⌃⇧PageDown |
| Create HTTP request | Ctrl+N, Ctrl+Alt+N | ⌘N, ⌥⌘N |
| Create folder | Ctrl+Shift+N | ⇧⌘N |
| Duplicate request | Ctrl+D | ⌘D |
| Delete request | Ctrl+Shift+Delete | ⇧⌘Delete |
| Pin or unpin request | Ctrl+Shift+P | ⇧⌘P |
| Focus URL | Ctrl+L | ⌘L |
| Change HTTP method | Ctrl+Shift+L | ⇧⌘L |
| Show request history | Ctrl+Shift+H | ⇧⌘H |
| Show request settings | Ctrl+Alt+Shift+, | ⌥⇧⌘, |
| Generate code | Ctrl+Shift+G | ⇧⌘G |
| Focus response | Ctrl+' | ⌘' |
| Beautify code editors | Ctrl+Shift+F | ⇧⌘F |
| Filter sidebar | Ctrl+Shift+F | ⇧⌘F |
| Toggle sidebar | Ctrl+\ | ⌘\ |
| Show environment editor | Ctrl+E | ⌘E |
| Switch environments | Ctrl+Shift+E | ⇧⌘E |
| Show a variable's source and value | Alt+Shift+U | ⌥⇧U |
| Show autocomplete | Ctrl+Space | ⌃Space |
| Edit cookies | Ctrl+K | ⌘K |
| Focus GraphQL explorer filter | Ctrl+Shift+I | ⇧⌘I |
| Collection or document settings | Ctrl+Shift+, | ⇧⌘, |
| Preferences | Ctrl+, | ⌘, |
| Keyboard shortcuts | Ctrl+Shift+/ | ⌃⇧⌘/ |
| Reload plugins | Ctrl+Shift+R | ⇧⌘R |

The quick switcher (Ctrl+P) searches the collection's requests: type words from a request's name, URL or folder. From the first release after 0.18.0 it also finds actions: those of the collection's menu, its pages, and the app's own, such as the decoder and Preferences. An action is listed after the requests and collections, or first when what you typed names it and is in no request; start with **>** to list only actions. Choosing one opens its dialog or page, and never sends or starts anything by itself. Ctrl+Tab lists the requests by when you last opened them, starting on the one before, so Ctrl+Tab then Enter goes back.

The open requests' tabs take a browser's keys, and are handled as Firefox's are. Ctrl+W closes the open one, and Ctrl+Shift+T opens the last one closed again, where it was. Ctrl+Shift+PageUp and Ctrl+Shift+PageDown move the open one a place to the left or the right; with the focus on a tab, Ctrl+Shift+Home and Ctrl+Shift+End move it to the start or the end. Ctrl+1 to Ctrl+8 show a tab by its number, and Ctrl+9 the last one (⌘ on macOS). The keys for Home, End and the numbers aren't in the preferences.

A tab also drags to another place along the strip, the others making room for it as it goes; Escape puts it back. Dragged off the strip and dropped, it's a window of its own, where it was dropped: that window's tabs are its own for as long as it's open, and a window's only tab takes its window along. Dropped on the tabs of another window that has the same collection open, it's that window's tab instead, at the place a line shows; a window left without a tab closes. A right click on one has the rest: **Move to Start**, **Move to End**, **Move to New Window**, **Close Tab**, **Close Tabs to Left**, **Close Tabs to Right**, **Close Other Tabs**, **Close All Tabs** and **Reopen Closed Tab**. On macOS, ⌘W closes the window once no tab is open.
