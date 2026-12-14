import * as NodeFSP from "node:fs/promises";
const site = new URL("../docs/site/", import.meta.url);
const { releases } = JSON.parse(await NodeFSP.readFile(new URL("releases.json", site), "utf8"));
const latest = releases.find((release) => release.stable === true && Array.isArray(release.assets));
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char],
  );
const assets =
  latest?.assets.filter(
    (asset) =>
      asset.validated === true &&
      /^[a-f0-9]{64}$/.test(asset.sha256) &&
      typeof asset.url === "string" &&
      asset.url.startsWith("https://github.com/ahrenatechnology/ahrena-code/releases/download/"),
  ) ?? [];
const page = new URL("downloads.html", site);
let html = await NodeFSP.readFile(page, "utf8");
html = html.replace(
  /(<div class="package" data-os="([^"]+)" data-arch="([^"]+)" data-format="([^"]+)">)([\s\S]*?)(<\/div>)/g,
  (_, start, os, arch, format, body, end) => {
    const asset = assets.find((a) => a.os === os && a.arch === arch && a.format === format);
    const control = asset
      ? `<a class="package-download" href="${escape(asset.url)}" title="SHA-256: ${escape(asset.sha256)}">Baixar ${escape(latest.version)} · ${escape(format)}</a>`
      : "<button disabled>Indisponível</button>";
    return (
      start +
      body.replace(
        /<button[\s\S]*?<\/button\s*>|<a\b[^>]*class="package-download"[^>]*>[\s\S]*?<\/a\s*>/,
        control,
      ) +
      end
    );
  },
);
const systems = { mac: "macOS", win: "Windows", linux: "Linux" };
const history = releases.slice(1).filter((release) => release.stable === true);
const historyHtml = history.length
  ? history
      .map(
        (release) =>
          `<h3>${escape(release.version)}</h3>` +
          release.assets
            .filter(
              (asset) =>
                asset.validated === true &&
                /^[a-f0-9]{64}$/.test(asset.sha256) &&
                typeof asset.url === "string" &&
                asset.url.startsWith(
                  "https://github.com/ahrenatechnology/ahrena-code/releases/download/",
                ),
            )
            .map(
              (asset) =>
                `<p>${escape(systems[asset.os])} · ${escape(asset.arch)} · <a href="${escape(asset.url)}" title="SHA-256: ${escape(asset.sha256)}">Baixar ${escape(release.version)} · ${escape(asset.format)}</a></p>`,
            )
            .join(""),
      )
      .join("")
  : "<p>Nenhuma versão anterior disponível para download público.</p>";
html = html.replace(
  /(<details id="history">)[\s\S]*?(<\/details>)/,
  `$1<summary>Versões anteriores</summary>${historyHtml}$2`,
);
function withVersionMetadata(content) {
  return content.replace(
    /(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/g,
    (_, start, json, end) => {
      const data = JSON.parse(json);
      for (const entity of data["@graph"] ?? []) {
        if (entity["@type"] === "SoftwareApplication") {
          if (latest) entity.softwareVersion = latest.version;
          else delete entity.softwareVersion;
        }
      }
      return start + JSON.stringify(data).replaceAll("<", "\\u003c") + end;
    },
  );
}
await NodeFSP.writeFile(page, withVersionMetadata(html));
const home = new URL("index.html", site);
let index = await NodeFSP.readFile(home, "utf8");
index = index.replace(
  /(<p class="download-note" id="download-note">)[\s\S]*?(<\/p>)/,
  `$1${latest ? `Versão ${escape(latest.version)} · ` : ""}Escolha o sistema e a arquitetura do seu computador.$2`,
);
await NodeFSP.writeFile(home, withVersionMetadata(index));
console.log(`Rendered ${assets.length} validated downloads into HTML.`);
