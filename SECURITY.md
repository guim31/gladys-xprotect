# Security policy

## Reporting a vulnerability

Please do **not** report a security problem in a public issue, pull request or
forum post.

Report it privately through GitHub instead: open the **Security** tab of this
repository, then **Report a vulnerability**.

No such button? Private reporting is not enabled yet: open an issue that only
asks the maintainers for a private contact, without any detail of the problem,
and send the report there.

Include, when you can:

- the version of the integration and of Gladys;
- what an attacker can do, and the steps to reproduce it;
- the log lines that help (remove tokens, passwords and addresses first).

The fix ships as a new version of the integration, and the advisory is
published once users can update.

## Supported versions

Only the latest release receives security fixes: update the integration from
Gladys before reporting a problem.

## Scope

In scope: the code of this repository and the Docker image it publishes. In
particular:

- **Secrets**: the password of the XProtect basic user lives in the Gladys
  configuration of the integration (a `secret` field). It is sent only to the
  identity provider of the configured API Gateway to get a token, and is never
  written to the logs, to `/data` or to an error message. The bearer token is
  kept in memory only and never logged. An address typed with credentials
  (`user:pass@host`) is refused. A password refused once is not tried again
  for 15 minutes unless the user asks, so the basic user is not locked.
- **`/data`**: the only file is `xprotect-state.json`: the system name and
  version, whether the Alarms API answers, the cameras (id, name, enabled). No
  secret, no image.
- **Network**: the integration talks only to the configured API Gateway
  (HTTPS by default, or HTTP when the address says so), never to a cloud. The
  certificate is checked unless the user enables "Accept a self-signed
  certificate".
- **Safety**: the only command is the user-defined event scene action, off by
  default; nothing of the surveillance system is a device command.

Out of scope: Gladys Assistant itself (see its
[security policy](https://github.com/GladysAssistant/Gladys/security/policy)),
and XProtect and the cameras (report those to Milestone Systems and the camera
makers).
