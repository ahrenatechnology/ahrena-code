const systems = { mac: "macOS", win: "Windows", linux: "Linux" };
const ua = navigator.userAgent;
const detected = /Android|iPhone|iPad/i.test(ua)
  ? null
  : /Mac/i.test(ua)
    ? "mac"
    : /Win/i.test(ua)
      ? "win"
      : /Linux/i.test(ua)
        ? "linux"
        : null;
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
    const box = document.querySelector("#architecture-options");
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Sistema operacional");
    for (const [value, label] of Object.entries(systems)) select.add(new Option(label, value));
    select.value = detected ?? "mac";
    box.append(select);
    const arch = document.createElement("select");
    arch.setAttribute("aria-label", "Arquitetura");
    arch.add(new Option("Escolha a arquitetura", ""));
    arch.add(new Option("ARM64 / Apple Silicon", "arm64"));
    arch.add(new Option("x64 / Intel", "x64"));
    box.append(arch);
    document.querySelector("#architecture summary").textContent = "Escolher sistema e arquitetura";
    const render = () => {
      arch.options[1].text = select.value === "mac" ? "Apple Silicon (ARM64)" : "ARM64";
      arch.options[2].text = select.value === "mac" ? "Intel (x64)" : "x64 (Intel / AMD)";
      const asset = assets.find((a) => a.os === select.value && a.arch === arch.value);
      button.disabled = !asset;
      button.textContent = asset
        ? `Baixar para ${systems[select.value]}`
        : `${systems[select.value]} · ${assets.some((a) => a.os === select.value) ? "escolha a arquitetura" : "indisponível"}`;
      button.onclick = asset
        ? () => {
            location.href = asset.url;
          }
        : null;
      document.querySelector("#download-note").textContent = asset
        ? `${latest.version} · ${asset.format}`
        : assets.some((a) => a.os === select.value)
          ? "Confirme a arquitetura do seu computador para baixar a versão estável."
          : "Downloads serão habilitados após a publicação e validação.";
    };
    select.onchange = render;
    arch.onchange = render;
    render();
    if (assets.length) document.querySelector("#architecture").open = true;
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
