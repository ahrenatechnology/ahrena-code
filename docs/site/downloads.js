const systems = { mac: "macOS", win: "Windows", linux: "Linux" };
const ua = navigator.userAgent;
const detected =
  /Android|iPhone|iPad/i.test(ua) || (/Mac/i.test(ua) && navigator.maxTouchPoints > 1)
    ? null
    : /Mac/i.test(ua)
      ? "mac"
      : /Win/i.test(ua)
        ? "win"
        : /Linux/i.test(ua)
          ? "linux"
          : null;
async function detectArchitecture() {
  if (!detected) return "";
  if (navigator.userAgentData?.getHighEntropyValues) {
    let timeout;
    try {
      const hints = await Promise.race([
        navigator.userAgentData.getHighEntropyValues(["architecture", "bitness"]),
        new Promise((resolve) => {
          timeout = setTimeout(() => resolve({}), 1500);
        }),
      ]);
      if (hints.bitness === "64") {
        if (hints.architecture === "arm") return "arm64";
        if (hints.architecture === "x86") return "x64";
      }
    } catch {
      // Restricted client hints leave the manual choice available.
    } finally {
      clearTimeout(timeout);
    }
  }
  if (/aarch64|arm64/i.test(ua)) return "arm64";
  // Intel in a macOS user agent also appears on Apple Silicon.
  if (detected === "linux" && /x86_64|amd64/i.test(ua)) return "x64";
  return "";
}
const architecture = detectArchitecture();
const valid = (asset) =>
  asset.validated === true &&
  /^[a-f0-9]{64}$/.test(asset.sha256) &&
  /^https:\/\/github\.com\/ahrenatechnology\/ahrena-code\/releases\/download\//.test(asset.url);
const link = (asset, version) => {
  const a = document.createElement("a");
  a.href = asset.url;
  a.textContent = `Baixar ${version} · ${asset.format}`;
  a.className = "package-download";
  a.title = `SHA-256: ${asset.sha256}`;
  return a;
};
async function init() {
  let releases = [];
  try {
    const response = await fetch("releases.json", { cache: "no-cache" });
    if (!response.ok) throw new Error("Unavailable");
    const data = await response.json();
    releases = data.releases.filter((r) => r.stable === true && Array.isArray(r.assets));
  } catch {
    /* Keep unavailable states when the catalog cannot be loaded. */
  }
  const latest = releases[0];
  const assets = latest?.assets.filter(valid) ?? [];
  const button = document.querySelector("#download");
  if (button) {
    const arch = await architecture;
    const format =
      detected === "linux"
        ? /Ubuntu|Debian/i.test(ua)
          ? "DEB"
          : "AppImage"
        : detected === "mac"
          ? "DMG"
          : "EXE";
    const asset = assets.find((a) => a.os === detected && a.arch === arch && a.format === format);
    const available = assets.some((a) => !detected || a.os === detected);
    button.disabled = !available;
    button.textContent = available
      ? detected
        ? `Baixar para ${systems[detected]}`
        : "Escolher download"
      : "Download indisponível";
    button.onclick = available
      ? () => {
          location.href = asset?.url ?? `downloads.html${detected ? `#${detected}` : ""}`;
        }
      : null;
    document.querySelector("#download-note").textContent = asset
      ? `${latest.version} · ${asset.format} · ${asset.arch === "arm64" ? "ARM64" : "x64"}`
      : available
        ? "Escolha a versão para o seu computador na página de downloads."
        : "Downloads serão habilitados após a publicação e validação.";
  }

  document.querySelectorAll("[data-os]").forEach((row) => {
    const asset = assets.find(
      (a) =>
        a.os === row.dataset.os && a.arch === row.dataset.arch && a.format === row.dataset.format,
    );
    if (asset) row.querySelector("button").replaceWith(link(asset, latest.version));
  });
  const history = document.querySelector("#history");
  if (history && releases.length > 1) {
    history.querySelectorAll("p").forEach((p) => p.remove());
    for (const release of releases.slice(1)) {
      const heading = document.createElement("h3");
      heading.textContent = release.version;
      history.append(heading);
      for (const asset of release.assets.filter(valid)) {
        const p = document.createElement("p");
        p.append(`${systems[asset.os]} · ${asset.arch} · `, link(asset, release.version));
        history.append(p);
      }
    }
  }
}
init();
