# Sign in to AWS

In the desktop app, enable **Cloud connections** in Settings → Labs. Open **Environments** from the Connections shortcut and use the AWS section.

Ahrena reads your IAM Identity Center sessions from the AWS CLI, so the AWS CLI v2 must be installed and the session signed in, as it is in your terminal.

The AWS section lists every IAM Identity Center session you use, one row each: the session name, the account and role in use, its state (**Valid** or **Expired**, with the expiry time) and a button. Use one session per organisation, for example one for each AWS access portal.

1. Add your sessions. Choose **Import from AWS config** to add every `sso-session` in your `~/.aws/config` at once, together with the profiles that point at it. Ahrena only reads that file; it never writes to it. Or choose **Add session** and enter a name, the IAM Identity Center **start URL** and the **region**.
2. Choose **Sign in** on a session (**Sign in** also renews one that has expired). Ahrena opens your browser and shows a confirmation code under that row. Check that the browser shows the same code, then complete authentication and MFA there.
3. Choose the AWS account and the role to use, under the same row. Ahrena verifies the account with AWS and adds the pair to that session's profiles.

Only one sign-in runs at a time. While one is waiting, the buttons of the other sessions are off until it finishes or you cancel it.

- **Cancel** stops a sign-in that is waiting for the browser or for your choice. It does not sign you out.
- **Sign out** deletes that session's stored sign-in token and asks AWS to end its IAM Identity Center session. The other sessions stay signed in. If the session has SSM tunnels open, Ahrena asks first and closes them before it signs out.
- **Remove** signs the session out and forgets it, with its profiles. Its open SSM tunnels are closed first. The other sessions are not touched.
- Disabling Labs cancels a pending sign-in and keeps your stored sign-ins.

## What Ahrena stores

- The IAM Identity Center access and refresh tokens of every session are stored only encrypted, with the operating system's secure storage (Keychain on macOS, Credential Manager on Windows, the desktop keyring on Linux). Nothing is written to `~/.aws/sso/cache` or to any other plain file.
- Temporary role credentials are kept in memory only, one set per session and profile. They are handed to a tool Ahrena starts only through that process's environment, never on its command line, and are discarded when you sign out or quit.
- If secure storage is unavailable (for example, a Linux desktop with no keyring, where Electron would fall back to a built-in password that is not real encryption), the sign-in works for this run only and is not kept after you quit. Ahrena tells you when this happens.
- Tokens and credentials are never shown in the interface, in logs or in error messages.

## Use SSM connections

The SSM section, below AWS, opens tunnels to machines in your AWS account through AWS Systems Manager. The connections use the AWS CLI session of the profile you choose, so the AWS CLI v2 must be installed and signed in. You do not need the Session Manager plugin.

1. Choose **Add connection**, or **Import from ~/.ssh/config** to start from a `Host` you already have. Pick the AWS session and the region, then the machine: choose **Search machines** to list the machines of that session and region that are online in Systems Manager and pick one, or type its id (`i-…` or `mi-…`) yourself. The search needs the session to be signed in, and it only reads. For an SSH connection, add the user and the ports to forward, from a port on this Mac to a port on the machine.
2. Choose **Start the tunnel**. When the session has expired, the main button is **Sign in to AWS and start the tunnel**: it signs in under the same card, then brings the tunnel up.
3. When the card says **Connected**, the forwarded ports are listed with their state. **Stop the tunnel** closes it; **Reconnect** closes it and opens it again.

An imported connection shows a `ProxyCommand` line to paste into that `Host` in your `~/.ssh/config`, so `ssh` and your editor reach the machine through Ahrena. Ahrena never changes that file.

A connection keeps its settings when you edit it, and a tunnel that is up is left alone until you stop it. A tunnel closes by itself when the AWS session it started with expires, so renew the session before that to keep it; the card warns you 15 minutes ahead. If a tunnel does not come up, the card says why in a few words: the session expired, a port on this Mac is busy, the machine's SSM agent is offline, the host is unknown in your `~/.ssh/config`, or the SSH key was refused.

Cloud authentication is separate from access to a Code environment. This increment does not install remote servers, or replace pairing and Sharing & access. GCP and Azure do not have production adapters in this increment.

See the [AWS IAM Identity Center documentation](https://docs.aws.amazon.com/singlesignon/latest/userguide/what-is.html) for where to find your start URL. Native sign-in still requires validation on an authorized test account; automated tests use simulated AWS clients.
