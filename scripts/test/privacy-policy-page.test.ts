// oxlint-disable effecttsgo/node-builtin-import -- reads the published static page synchronously
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const PAGE = NodePath.join(import.meta.dirname, "../../docs/site/privacy-policy/index.html");

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

function visibleText(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\s+/g, " ")
    .trim();
}

function sectionParagraphs(html: string, heading: string): string[] {
  const start = html.indexOf(`<h2>${heading}</h2>`);
  if (start === -1) return [];
  const end = html.indexOf("<h2>", start + 1);
  const section = html.slice(start, end === -1 ? undefined : end);
  return [...section.matchAll(/<p>([\s\S]*?)<\/p>/g)].map((match) => visibleText(match[1] ?? ""));
}

const APPROVED_TELEMETRY_PARAGRAPHS = [
  "As versões oficiais do Ahrena Code enviam eventos de uso ao projeto do Ahrena Code no PostHog, com coleta nos Estados Unidos (us.i.posthog.com). Quem administra a instalação pode apontar a coleta para outro destino com AHRENA_CODE_TELEMETRY_HOST e AHRENA_CODE_TELEMETRY_KEY. Versões sem chave configurada, como builds de desenvolvimento e forks, não enviam eventos de uso. Versões anteriores à migração ainda podem usar o serviço de telemetria herdado do T3; confira a versão e desative a coleta se necessário.",
  "Quando habilitada, a telemetria envia metadados de uso, versões, categorias de eventos e medidas técnicas associados a um identificador de instalação aleatório, com hash. Os eventos também levam, com hash, o identificador de cada dispositivo cliente que se conecta e, se a instalação ou o cliente estiver conectado a uma conta do Ahrena Connect, o identificador dessa conta. Os eventos comuns não incluem prompts, conteúdo de arquivos, credenciais ou nomes de dispositivos. Ao usar o Ahrena Connect, tempos de conexão, caminhos de requisição, identificadores de conta, de dispositivo móvel, de ambiente e de conversa, tipos de erro e os registros de erro e os dados de desempenho do aplicativo móvel, que podem incluir rastros de pilha, são enviados ao Axiom para diagnóstico, sem endereços.",
  'Para desabilitar a coleta, defina AHRENA_CODE_TELEMETRY_ENABLED=false ou DO_NOT_TRACK=1 no ambiente do servidor ou do aplicativo desktop. Uma política administrada com "telemetry": false também proíbe a coleta, e ambientes de CI a desabilitam por padrão. A configuração é por servidor, incluindo ambientes remotos. Desabilitar essa telemetria não interrompe os dados necessários às chamadas dos provedores que você escolheu.',
];

describe("published privacy policy page", () => {
  const html = NodeFS.readFileSync(PAGE, "utf8");

  it("opens the telemetry section with the approved paragraphs", () => {
    expect(sectionParagraphs(html, "Telemetria e feedback").slice(0, 3)).toEqual(
      APPROVED_TELEMETRY_PARAGRAPHS,
    );
  });

  it("carries the approved update date", () => {
    expect(visibleText(html)).toContain("Atualizada em 20 de dezembro de 2026.");
  });
});
