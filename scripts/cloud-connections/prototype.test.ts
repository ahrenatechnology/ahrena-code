import { expect, it } from "vite-plus/test";
import { planTunnel, type CloudTarget } from "./plan.ts";
import { assessVpnPlacement } from "./isolation.ts";
import { openFixtureTunnel } from "./prototype.ts";

const aws: CloudTarget = {
  provider: "aws",
  profile: "fixture",
  accountId: "111111111111",
  region: "us-east-1",
  instanceId: "i-11111111111111111",
};
const gcp: CloudTarget = {
  provider: "gcp",
  account: "qa@example.test",
  project: "qa-orbit",
  zone: "us-central1-a",
  instance: "orbit",
};
const request = { target: aws, environmentId: "fixture-atlas", localPort: 40000, remotePort: 3773 };

it("pins provider-specific context and avoids shell interpolation or implicit installation", () => {
  const ssm = planTunnel(request);
  expect(ssm.args).toContain("AWS-StartPortForwardingSession");
  expect(ssm.expectedCloudIdentity).toBe("111111111111");
  expect(() =>
    planTunnel({ ...request, target: { ...aws, profile: "--endpoint-url=bad" } }),
  ).toThrow();
  expect(() => planTunnel({ ...request, localPort: 0 })).toThrow();
  const iap = planTunnel({ ...request, target: gcp });
  expect(iap.args).toContain("--local-host-port=127.0.0.1:40000");
  expect(iap.args).toContain("--project=qa-orbit");
  expect(iap.args).not.toContain("--iap-tunnel-disable-connection-check");
  const subscription = "11111111-1111-1111-1111-111111111111";
  const azure: CloudTarget = {
    provider: "azure",
    tenantId: subscription,
    subscriptionId: subscription,
    resourceGroup: "qa",
    bastion: "qa-bastion",
    vmResourceId: `/subscriptions/${subscription}/resourceGroups/qa/providers/Microsoft.Compute/virtualMachines/atlas`,
  };
  expect(planTunnel({ ...request, target: azure }).environment).toEqual({
    AZURE_EXTENSION_USE_DYNAMIC_INSTALL: "no",
  });
  expect(() =>
    planTunnel({
      ...request,
      target: { ...azure, subscriptionId: "22222222-2222-2222-2222-222222222222" },
    }),
  ).toThrow(/subscription/);
});

it("rejects shared-host ambiguity across IPv4, IPv6 and DNS without certifying other placements", () => {
  const a = {
    environmentId: "atlas",
    executionHost: "local",
    routes: ["10.0.0.0/8", "fd00::/8"],
    dnsDomains: ["corp.test"],
  };
  const b = {
    environmentId: "orbit",
    executionHost: "local",
    routes: ["10.1.2.0/24", "fd12::/16", "0.0.0.0/0"],
    dnsDomains: ["dev.corp.test."],
  };
  const result = assessVpnPlacement([a, b]);
  expect(result.conflicts[0]?.reasons).toEqual([
    "shared-network-boundary",
    "overlapping-routes",
    "default-route",
    "ambiguous-dns",
  ]);
  expect(assessVpnPlacement([a, { ...b, executionHost: "different-machine" }])).toEqual({
    decision: "runtime-verification-required",
    conflicts: [],
    isolationProven: false,
  });
  expect(
    assessVpnPlacement([a, { ...b, routes: ["192.168.1.0/24"], dnsDomains: ["other.test"] }])
      .decision,
  ).toBe("separate-network-boundaries-required");
  expect(() => assessVpnPlacement([{ ...a, routes: ["fd00::/129"] }])).toThrow();
});

it("keeps native fixture destinations separate and fails closed after a tunnel exits", async () => {
  const a = await openFixtureTunnel({ target: aws, environmentId: "fixture-atlas" });
  let b: Awaited<ReturnType<typeof openFixtureTunnel>> | undefined;
  try {
    b = await openFixtureTunnel({ target: gcp, environmentId: "fixture-orbit" });
    expect(a.httpBaseUrl).not.toBe(b.httpBaseUrl);
    expect(await a.verify()).toBe("fixture-atlas");
    expect(await b.verify()).toBe("fixture-orbit");
    expect(a.kernelIsolation).toBe(false);
    await a.close();
    await expect(a.verify()).rejects.toThrow(/no fallback/);
    expect(await b.verify()).toBe("fixture-orbit");
    await expect(
      openFixtureTunnel({
        target: aws,
        environmentId: "fixture-atlas",
        reportedEnvironmentId: "fixture-orbit",
      }),
    ).rejects.toThrow(/identity mismatch/);
  } finally {
    await a.close();
    await b?.close();
  }
});
