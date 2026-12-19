export type CloudTarget =
  | { provider: "aws"; profile: string; accountId: string; region: string; instanceId: string }
  | { provider: "gcp"; account: string; project: string; zone: string; instance: string }
  | {
      provider: "azure";
      tenantId: string;
      subscriptionId: string;
      resourceGroup: string;
      bastion: string;
      vmResourceId: string;
    };

export interface TunnelRequest {
  target: CloudTarget;
  environmentId: string;
  localPort: number;
  remotePort: number;
}

function token(value: string, pattern = /^[A-Za-z0-9][A-Za-z0-9_.@+-]{0,255}$/): string {
  if (!pattern.test(value)) throw new Error("Invalid cloud target identifier");
  return value;
}

function port(value: number): string {
  if (!Number.isInteger(value) || value < 1024 || value > 65535)
    throw new Error("Invalid unprivileged tunnel port");
  return String(value);
}

export function planTunnel(request: TunnelRequest) {
  const localPort = port(request.localPort);
  const remotePort = port(request.remotePort);
  token(request.environmentId);
  const target = request.target;
  switch (target.provider) {
    case "aws": {
      token(target.accountId, /^\d{12}$/);
      token(target.region, /^[a-z]{2}(?:-[a-z]+)+-\d$/);
      token(target.instanceId, /^(?:i|mi)-[a-f0-9]{8,32}$/);
      const profile = token(target.profile);
      return {
        executable: "aws",
        args: [
          "ssm",
          "start-session",
          "--profile",
          profile,
          "--region",
          target.region,
          "--target",
          target.instanceId,
          "--document-name",
          "AWS-StartPortForwardingSession",
          "--parameters",
          JSON.stringify({ portNumber: [remotePort], localPortNumber: [localPort] }),
        ],
        contextCheck: ["sts", "get-caller-identity", "--profile", profile, "--output", "json"],
        contextCheckIsLive: true,
        expectedCloudIdentity: target.accountId,
        prerequisites: [
          "aws-cli-v2",
          "session-manager-plugin",
          "managed-node-online",
          "ssm-session-permission",
        ],
        environment: { AWS_PAGER: "" },
      };
    }
    case "gcp": {
      const account = token(target.account);
      const project = token(target.project, /^[a-z][a-z0-9-]{4,61}[a-z0-9]$/);
      const zone = token(target.zone);
      const instance = token(target.instance, /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
      return {
        executable: "gcloud",
        args: [
          "compute",
          "start-iap-tunnel",
          instance,
          remotePort,
          `--local-host-port=127.0.0.1:${localPort}`,
          `--project=${project}`,
          `--zone=${zone}`,
          `--account=${account}`,
          "--quiet",
        ],
        contextCheck: ["auth", "list", `--filter=account:${account}`, "--format=json"],
        contextCheckIsLive: false,
        expectedCloudIdentity: account,
        prerequisites: [
          "gcloud",
          "iap-tunnel-permission",
          "iap-firewall-rule",
          "reachable-instance-port",
        ],
        environment: { CLOUDSDK_CORE_DISABLE_PROMPTS: "1" },
      };
    }
    case "azure": {
      const guid = /^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$/;
      const subscription = token(target.subscriptionId, guid);
      token(target.tenantId, guid);
      token(target.resourceGroup);
      token(target.bastion);
      const vm =
        /^\/subscriptions\/([^/]+)\/resourceGroups\/([A-Za-z0-9_.()-]+)\/providers\/Microsoft\.Compute\/virtualMachines\/([A-Za-z0-9_.-]+)$/i.exec(
          target.vmResourceId,
        );
      if (!vm || vm[1]?.toLowerCase() !== subscription.toLowerCase())
        throw new Error("VM subscription differs from selected subscription");
      return {
        executable: "az",
        args: [
          "network",
          "bastion",
          "tunnel",
          "--subscription",
          subscription,
          "--resource-group",
          target.resourceGroup,
          "--name",
          target.bastion,
          "--target-resource-id",
          target.vmResourceId,
          "--resource-port",
          remotePort,
          "--port",
          localPort,
        ],
        contextCheck: ["account", "show", "--subscription", subscription, "--output", "json"],
        contextCheckIsLive: false,
        expectedCloudIdentity: `${target.tenantId}/${subscription}`,
        prerequisites: [
          "azure-cli",
          "preinstalled-bastion-extension",
          "existing-bastion-tunneling-enabled",
          "bastion-access-permission",
        ],
        environment: { AZURE_EXTENSION_USE_DYNAMIC_INSTALL: "no" },
      };
    }
  }
}
