# Sign in to AWS

In the desktop app, enable **Cloud connections** in Settings → Labs. Open **Environments** from the Connections shortcut, then choose **Check profiles** in the AWS section.

The AWS CLI v2 must already be installed, with an IAM Identity Center profile configured. Ahrena currently supports profile names up to 128 characters using letters, numbers, periods, underscores and hyphens, starting with a letter or number. It does not install the CLI or configure your cloud account.

- **Check profiles** reads the names available to the local CLI. It does not sign in or contact AWS for account identity.
- **Check session** asks AWS to verify the selected profile and displays the account ID. It never launches sign-in automatically. A successful check describes that moment; sessions can expire later.
- **Sign in** starts the AWS CLI's browser login for the selected profile, then verifies the account. Complete authentication and MFA in your browser. Credentials remain with the AWS CLI; Ahrena does not copy token caches or collect passwords.
- **Cancel** stops the pending operation owned by Ahrena. It is not logout and does not revoke a sign-in that already completed. Closing the settings panel leaves the operation visible when you return. Disabling Labs cancels pending operations; existing AWS configuration and sessions are preserved. Quitting Ahrena stops its pending CLI processes without running AWS logout.

Cloud authentication is separate from access to a Code environment. SSM can list existing managed nodes and open a tunnel to a running Code server on macOS and Linux. It does not install remote servers or replace pairing and Sharing & access. GCP and Azure do not have production adapters in this increment.

See the [AWS IAM Identity Center setup guide](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html) for configuring a profile. Native sign-in still requires validation on an authorized test account; automated tests use simulated CLI processes.

## Reach an existing Code server with SSM

After verifying an AWS profile, choose it under **Managed machines**, enter its region, and select **Find machines**. Ahrena verifies the account again and lists up to 250 existing SSM managed nodes. This is not the full EC2 inventory: stopped/unmanaged instances are not listed. Online status does not prove you have permission to open a session.

Enter the port where Code is already running on the remote machine, then select **Open tunnel**. You need the local Session Manager plugin, an online SSM Agent and existing permissions for the target and `AWS-StartPortForwardingSession`. Ahrena does not provision machines, change IAM or install agents. Account identity and node status are checked again before starting the session.

The app owns the CLI process and its local loopback port. It waits for the plugin to report that port open, then checks the Code environment descriptor. **Pair environment** opens the existing pairing dialog with that environment identity; complete the normal Code access approval there. A cloud login or an open tunnel never grants Code access on its own. Existing environment identity and Sharing & access remain authoritative.

**Disconnect** cancels discovery/connection or stops the owned tunnel. Closing this panel keeps the tunnel running; quitting the app or disabling Cloud connections stops the owned process. The remote server and AWS sign-in stay intact. If the process drops, the app clears its usable tunnel state; it does not silently restart or install anything. Reopen the tunnel explicitly and use pairing to add the newly verified route. Saved environments, conversations and previous access records are preserved. Current tunnel ownership is not persisted across app restarts.

Only one SSM operation/tunnel runs at a time in this increment. This is not VPN network isolation. Windows SSM control is withheld because the current process-tree cleanup cannot guarantee removal of a plugin that outlives its parent there. Native AWS session behavior still needs authorized validation; automated process tests start a synthetic local CLI/plugin fixture only.

See [AWS Session Manager prerequisites and port forwarding](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-sessions-start.html).
