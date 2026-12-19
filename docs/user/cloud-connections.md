# Sign in to AWS

In the desktop app, enable **Cloud connections** in Settings → Labs. Open **Environments** from the Connections shortcut and use the AWS section.

Ahrena signs in to AWS IAM Identity Center itself, through the AWS SDK. The AWS CLI is not required and does not need to be installed.

1. Enter your IAM Identity Center **start URL** and **region**, then choose **Save**. If your `~/.aws/config` already defines an `sso-session`, an **Import** button for it fills these fields. Ahrena only reads that file; it never writes to it.
2. Choose **Sign in**. Ahrena opens your browser and shows a confirmation code. Check that the browser shows the same code, then complete authentication and MFA there.
3. Choose the AWS account and the role to use. Ahrena verifies the account with AWS and shows the account, the role and when the session expires.

- **Check session** asks AWS again which account the session belongs to. It never starts a sign-in. A successful check describes that moment; sessions can expire later.
- **Cancel** stops a sign-in that is waiting for the browser. It does not sign you out.
- **Sign out** deletes the stored sign-in token and asks AWS to end the IAM Identity Center session.
- Disabling Labs cancels a pending sign-in and keeps your stored sign-in.

## What Ahrena stores

- The IAM Identity Center access and refresh tokens are stored only encrypted, with the operating system's secure storage (Keychain on macOS, Credential Manager on Windows, the desktop keyring on Linux). Nothing is written to `~/.aws/sso/cache` or to any other plain file.
- Temporary role credentials are kept in memory only. They are handed to a tool Ahrena starts only through that process's environment, never on its command line, and are discarded when you sign out or quit.
- If secure storage is unavailable (for example, a Linux desktop with no keyring, where Electron would fall back to a built-in password that is not real encryption), the sign-in works for this run only and is not kept after you quit. Ahrena tells you when this happens.
- Tokens and credentials are never shown in the interface, in logs or in error messages.

Cloud authentication is separate from access to a Code environment. This increment does not yet discover cloud machines, start SSM tunnels, install remote servers, or replace pairing and Sharing & access. GCP and Azure do not have production adapters in this increment.

See the [AWS IAM Identity Center documentation](https://docs.aws.amazon.com/singlesignon/latest/userguide/what-is.html) for where to find your start URL. Native sign-in still requires validation on an authorized test account; automated tests use simulated AWS clients.
