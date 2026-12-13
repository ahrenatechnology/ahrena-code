import { readFile, writeFile } from "node:fs/promises";
const site = new URL("../docs/site/", import.meta.url);
const { releases } = JSON.parse(await readFile(new URL("releases.json", site), "utf8"));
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
let html = await readFile(page, "utf8");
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
await writeFile(page, html);
console.log(`Rendered ${assets.length} validated downloads into HTML.`);
