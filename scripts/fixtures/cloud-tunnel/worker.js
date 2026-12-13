import * as NodeHttp from "node:http";

// A disposable protocol fixture: no vendor CLI, VPN, routes, DNS or credentials.
const environmentId = process.argv[2];
const server = NodeHttp.createServer((request, response) => {
  if (request.url !== "/.well-known/t3/environment" || request.headers.authorization) {
    response.writeHead(403).end();
    return;
  }
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ environmentId }));
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  process.stdout.write(JSON.stringify({ port: address.port }) + "\n");
});
process.on("SIGTERM", () => {
  server.closeAllConnections();
  server.close(() => process.exit(0));
});
