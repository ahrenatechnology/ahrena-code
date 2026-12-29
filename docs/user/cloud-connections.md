# Sign in to AWS

In the desktop app, enable **Cloud connections** in Settings → Labs. Open **Environments** from the Connections shortcut and use the AWS section.

Ahrena shows the IAM Identity Center sessions you already use in your terminal, and signs them in with the AWS CLI. It needs AWS CLI v2. When the CLI is missing or is version 1, the AWS section is not available.

The AWS section lists one row per session: the session name, the account and role in use, its state (**Valid**, **Expired** with the expiry time, or **No session** when you have never signed in) and a button.

1. Ahrena reads your sessions and their profiles from `~/.aws/config`, or from the file `AWS_CONFIG_FILE` points to. It reads the file when the section opens and again whenever the file changes. **Import from AWS config** reads it again on demand. Ahrena never writes to that file, so to add or change a session, edit the config as you do today.
2. The state comes from the AWS CLI, so a session you already signed in to in your terminal shows as **Valid** without a new sign-in.
3. Choose **Sign in** on a session (**Sign in again** renews a valid one). Ahrena runs `aws sso login` for it, with a confirmation code shown under the row or in your browser, and you complete authentication and MFA there. When the login ends, the row checks the session again. The session is shared with the terminal: signing in here signs you in there, and the other way round.

Only one sign-in runs at a time. While one is waiting, the buttons of the other sessions are off until it finishes or you cancel it. **Cancel** stops a sign-in that is waiting; it does not sign you out. Disabling Labs also cancels a pending sign-in.

There is no sign-out or remove in the app, because the session belongs to the AWS CLI. To sign out, run `aws sso logout` in your terminal. To remove a session, delete it from your AWS config.

## What Ahrena stores

- Ahrena stores no AWS token. The AWS CLI keeps its own sign-in cache in `~/.aws/sso/cache`, and Ahrena keeps only the expiry time from that file. SSM connections let the AWS SDK use the CLI's cached sign-in in memory; Ahrena never stores, shows, logs or copies a token.
- The sign-in stored by Ahrena v0.9.0 is deleted when the app starts.

## Use SSM connections

The SSM section, below AWS, opens tunnels to machines in your AWS account through AWS Systems Manager. The connections use the AWS CLI session of the session you choose, so the AWS CLI v2 must be installed and signed in. You do not need the Session Manager plugin.

1. Choose **Add connection**, or **Import from ~/.ssh/config** to start from a `Host` you already have. Pick the AWS session and the region, then the machine: choose **Search machines** to list the machines of that session and region that are online in Systems Manager and pick one, or type its id (`i-…` or `mi-…`) yourself. The search needs the session to be signed in, and it only reads. For an SSH connection, add the user and the ports to forward, from a port on this Mac to a port on the machine.
2. Choose **Start the tunnel**. When the session has expired, the main button is **Sign in to AWS and start the tunnel**: it signs in under the same card, then brings the tunnel up.
3. When the card says **Connected**, the forwarded ports are listed with their state. **Stop the tunnel** closes it; **Reconnect** closes it and opens it again.

An imported connection shows a `ProxyCommand` line to paste into that `Host` in your `~/.ssh/config`, so `ssh` and your editor reach the machine through Ahrena. Ahrena never changes that file.

A connection keeps its settings when you edit it, and a tunnel that is up is left alone until you stop it. A tunnel closes by itself when the AWS CLI reports its session expired; sign in again to bring it back. A tunnel that drops on its own while the session is still valid is started again by Ahrena, up to three times over about a minute, and the card reads **Starting** meanwhile; when the last try fails, the card says why. If a tunnel does not come up, the card says why in a few words: the session expired, a port on this Mac is busy, the machine's SSM agent is offline, the host is unknown in your `~/.ssh/config`, or the SSH key was refused.

Cloud authentication is separate from access to a Code environment. This increment does not install remote servers, or replace pairing and Sharing & access. GCP and Azure do not have production adapters in this increment.

See the [AWS CLI documentation on IAM Identity Center](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html) to set up a session in your AWS config.
