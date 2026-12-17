import { describe, expect, it } from "vite-plus/test";
import { resolveAnalyticsDestination } from "./destination.ts";
const defaults = { url: "https://analytics.example/i/v1/logs", projectToken: "phc_synthetic" };
const config = { otlpLogsExport: { protocol: "http/json" as const, headers: undefined } };
describe("analytics destination", () => {
  it("uses the release destination without enabling diagnostic exporters", () => {
    expect(resolveAnalyticsDestination(config, defaults)).toEqual({
      url: defaults.url,
      protocol: "http/json",
      headers: { authorization: "Bearer phc_synthetic" },
    });
    expect(config).not.toHaveProperty("otlpLogsUrl");
  });
  it("replaces the default destination and credentials with the custom collector", () => {
    expect(
      resolveAnalyticsDestination(
        {
          otlpLogsUrl: "http://localhost:4318/v1/logs",
          otlpLogsExport: {
            protocol: "http/protobuf",
            headers: { authorization: "Bearer own-token" },
          },
        },
        defaults,
      ),
    ).toEqual({
      url: "http://localhost:4318/v1/logs",
      protocol: "http/protobuf",
      headers: { authorization: "Bearer own-token" },
    });
  });
  it("does not leak default credentials to an unauthenticated collector", () => {
    expect(
      resolveAnalyticsDestination(
        { ...config, otlpLogsUrl: "http://localhost:4318/v1/logs" },
        defaults,
      )?.headers,
    ).toBeUndefined();
  });
  it("does not export without a complete default or with a personal API key", () => {
    expect(resolveAnalyticsDestination(config)).toBeUndefined();
    expect(
      resolveAnalyticsDestination(config, { ...defaults, projectToken: "phx_personal" }),
    ).toBeUndefined();
    expect(resolveAnalyticsDestination(config, { ...defaults, url: "" })).toBeUndefined();
  });
});
