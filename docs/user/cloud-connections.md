# Sign in to AWS

In the desktop app, enable **Cloud connections** in Settings → Labs. Open **Environments** from the Connections shortcut, then choose **Check profiles** in the AWS section.

The AWS CLI v2 must already be installed, with an IAM Identity Center profile configured. Ahrena currently supports profile names up to 128 characters using letters, numbers, periods, underscores and hyphens, starting with a letter or number. It does not install the CLI or configure your cloud account.

- **Check profiles** reads the names available to the local CLI. It does not sign in or contact AWS for account identity.
- **Check session** asks AWS to verify the selected profile and displays the account ID. It never launches sign-in automatically. A successful check describes that moment; sessions can expire later.
- **Sign in** starts the AWS CLI's browser login for the selected profile, then verifies the account. Complete authentication and MFA in your browser. Credentials remain with the AWS CLI; Ahrena does not copy token caches or collect passwords.
- **Cancel** stops the pending operation owned by Ahrena. It is not logout and does not revoke a sign-in that already completed. Closing the settings panel leaves the operation visible when you return. Disabling Labs cancels pending operations; existing AWS configuration and sessions are preserved. Quitting Ahrena stops its pending CLI processes without running AWS logout.

Cloud authentication is separate from access to a Code environment. This increment does not yet discover cloud machines, start SSM tunnels, install remote servers, or replace pairing and Sharing & access. GCP and Azure do not have production adapters in this increment.

See the [AWS IAM Identity Center setup guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html) for configuring a profile. Native sign-in still requires validation on an authorized test account; automated tests use simulated CLI processes.
