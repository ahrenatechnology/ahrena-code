const { spawn } = require("node:child_process");
const http = require("node:http");
const args = process.argv.slice(2);
if (args[0] === "sts") {
  process.stdout.write(JSON.stringify("111111111111"));
} else if (args.includes("describe-instance-information")) {
  process.stdout.write(
    JSON.stringify({
      nodes: [{ id: "i-0123456789abcdef0", status: "Online", platform: "Linux" }],
      nextToken: null,
    }),
  );
} else if (args.includes("start-session")) {
  const parameters = args[args.indexOf("--parameters") + 1];
  spawn(process.execPath, [__filename, "plugin", parameters], { stdio: "inherit" });
  setInterval(() => {}, 60_000);
} else if (args[0] === "plugin") {
  const port = Number(JSON.parse(args[1]).localPortNumber[0]);
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        environmentId: "fixture-env",
        label: "Atlas",
        platform: { os: "linux", arch: "x64" },
        serverVersion: "1.0.0",
        capabilities: { repositoryIdentity: true },
      }),
    );
  });
  process.on("SIGTERM", () => {});
  server.listen(port, "127.0.0.1", () =>
    process.stdout.write(`Port ${port} opened for sessionId synthetic-session\n`),
  );
} else {
  process.exitCode = 2;
}
