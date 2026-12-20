# Sign in to AWS

In the desktop app, enable **Cloud connections** in Settings → Labs. Open **Environments** from the Connections shortcut and use the AWS section.

Ahrena signs in to AWS IAM Identity Center itself, through the AWS SDK. The AWS CLI is not required and does not need to be installed.

The AWS section lists every IAM Identity Center session you use, one row each: the session name, its profiles (the account and role pairs known for it), its state (**Valid** or **Expired**, with the expiry time) and a button. Use one session per organisation, for example one for each AWS access portal.

1. Add your sessions. Choose **Import from AWS config** to add every `sso-session` in your `~/.aws/config` at once, together with the profiles that point at it. Ahrena only reads that file; it never writes to it. Or choose **Add session** and enter a name, the IAM Identity Center **start URL** and the **region**.
2. Choose **Sign in** on a session (**Sign in again** when it is already signed in or expired). Ahrena opens your browser and shows a confirmation code under that row. Check that the browser shows the same code, then complete authentication and MFA there.
3. Choose the AWS account and the role to use, under the same row. Ahrena verifies the account with AWS and adds the pair to that session's profiles.

Only one sign-in runs at a time. While one is waiting, the buttons of the other sessions are off until it finishes or you cancel it.

- **Cancel** stops a sign-in that is waiting for the browser or for your choice. It does not sign you out.
- **Sign out** deletes that session's stored sign-in token and asks AWS to end its IAM Identity Center session. The other sessions stay signed in.
- **Remove** signs the session out and forgets it, with its profiles. The other sessions are not touched.
- Disabling Labs cancels a pending sign-in and keeps your stored sign-ins.

## What Ahrena stores

- The IAM Identity Center access and refresh tokens of every session are stored only encrypted, with the operating system's secure storage (Keychain on macOS, Credential Manager on Windows, the desktop keyring on Linux). Nothing is written to `~/.aws/sso/cache` or to any other plain file.
- Temporary role credentials are kept in memory only, one set per session and profile. They are handed to a tool Ahrena starts only through that process's environment, never on its command line, and are discarded when you sign out or quit.
- If secure storage is unavailable (for example, a Linux desktop with no keyring, where Electron would fall back to a built-in password that is not real encryption), the sign-in works for this run only and is not kept after you quit. Ahrena tells you when this happens.
- Tokens and credentials are never shown in the interface, in logs or in error messages.

Cloud authentication is separate from access to a Code environment. This increment does not yet discover cloud machines, start SSM tunnels, install remote servers, or replace pairing and Sharing & access. GCP and Azure do not have production adapters in this increment.

See the [AWS IAM Identity Center documentation](https://docs.aws.amazon.com/singlesignon/latest/userguide/what-is.html) for where to find your start URL. Native sign-in still requires validation on an authorized test account; automated tests use simulated AWS clients.
