# Security findings

What a [security check](security-checks.md), the access matrix or a [fuzz run](fuzzing.md) finds goes when the window closes. Keep a finding, and it stays with its collection: to follow up, test again, and pass on in a report.

## Keep one

**Keep** is beside each finding in a response's **Security** tab, in the results of **Run Security Tests**, **Check Token** and **Check Sign-Out**, and in Security Checks. The access matrix has it on an answer that isn't as expected, and a fuzz run on each attempt. **Keep as Finding…**, at the end of what the response shows, is for what you saw in it yourself: give it a title.

The dialog shows what will be kept, as it will be kept. Set the severity, add a note, and choose **Keep**.

One finding is kept once for each request: again for another parameter or another user, but not for each time it's seen. **Keep Again** puts what shows it now in place of what did. Your note stays, and so does the severity, unless the new one is higher.

## What is kept, and where

- What is wrong, the request's name, method and address, the environment it was sent with, and as whom.
- What was sent and what came back, and the request as it is to compare, when the check has them. Security Checks, the access matrix and a fuzz run have the address and the status, not the answers.

The app takes credentials and values out before it shows or saves any of it, and puts `•••` in their place:

- What it knows is secret: the credentials that were sent, the secrets in the collection's environments, its auth settings, tokens and cookies. It looks for them as they are, and as base64, hex, or escaped for a URL, JSON or HTML.
- What looks secret: tokens, long random text, private keys, card numbers and email addresses.
- The value of each query parameter, and of each header but a few that say nothing of anyone.
- The values in a body. JSON keeps its names and the type of each value. Any other body is left out, but for its kind and size.

That can take out more than it has to. It can also miss a secret that is a plain word, in a path say, that the app doesn't know is one: look at the preview before you keep it. Email addresses you write in a note or a reason stay.

Findings are on this computer only. They aren't synced to Git, a folder or a team server, aren't in an export, aren't copied with the collection, and aren't given to an AI client. They're deleted with the collection. The app's own [snapshots](getting-started.md#snapshots) and backups of your data do have them, also after you delete a finding, until those are deleted too.

A collection keeps 500 at most.

## Follow them up

**Security Findings**, in the collection's menu, lists them, the worst first. Choose which to show by state:

| State | |
| --- | --- |
| Open | It's still to be dealt with. |
| Accepted | It's known, and stays. Say why. |
| False positive | It isn't a problem. A reason is optional. |
| Fixed (retested) | A retest showed that the server does right. |
| Marked as fixed by you | You said so. |

A finding that is accepted or a false positive is out of the request's Security tab and its count, for that request alone. A line there says how many there are, and shows them. If it's found with a higher severity than you accepted, it's listed again.

A fixed finding that you keep again is open again.

## Test one again

**Retest** runs the one test that found it, and nothing else. It says how many requests it may send, with which environment and as whom, and asks for the hosts as every test does. Only test an API you're allowed to test.

- **Fixed** is said when the request was answered as before, to the same address as the same user, the request asked for the same as when it was found, and the server was seen to do right in both tries.
- **Still there** is said when the test found it again. A finding marked as fixed is then open again.
- **Could not tell** is everything else, with the reason: an outage, a redirect, a rate limit, an ended login, another host, an address that is partly masked, a request that was edited, or one that asked for something else. The finding stays as it was.

An edit is any change to what is sent: the address with its query, the method, headers, body, auth or scripts of the request, or what its folders give it. A new name or place in the sidebar isn't one.

What was sent is compared as well, as an environment or a tag can change it with no edit: the address, the query, the headers and the cookies that aren't a login. Credentials are left out, so a fresh token is fine. The values of `key`, `user_key` and headers such as `X-Auth-Tenant` do count, as they can say what is asked for. A request with a value that is new on every send, such as a time or a random id, can never be told to be the same, and neither can one whose body has a variable, a tag, a file or a script to change it.

If the request still tests the same thing, mark the finding as fixed yourself.

Where three or more servers take turns to answer, a retest may miss one that isn't fixed yet.

A refusal of another user, or of one with less privilege, is never counted as fixed by itself: their login may have ended, or the environment may be another user's by now. The result says whether they were seen to be signed in. If they were, and it's still the same user, mark it as fixed.

The other kinds can't be tested again from here. The finding says what to run instead.

## Reports

**Report…** makes one of the findings that are shown, as Markdown or HTML. You see it before you save it. For each finding it says what is wrong, where, what was sent and came back, how to fix it and how to check it. Those that are accepted or false positives come last, with the reasons.

**Copy as Markdown** and **Save Markdown** give one finding, for a ticket.

A report has no credentials, but it names your hosts, paths and requests, and has your notes and reasons. The HTML page loads and runs nothing.
