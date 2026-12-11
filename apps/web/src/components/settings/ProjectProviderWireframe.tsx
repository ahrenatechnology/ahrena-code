import { useState } from "react";
import { T, useGT } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type ProjectName = "Ahrena" | "Barte Platform";
type Draft = { accounts: string[]; quota: boolean; transient: boolean };

/** Ephemeral, synthetic review fixture; no settings RPC or provider calls. */
export function ProjectProviderWireframe() {
  const gt = useGT();
  const [enabled, setEnabled] = useState(false);
  const [project, setProject] = useState<ProjectName>("Ahrena");
  const [stopped, setStopped] = useState<Record<ProjectName, boolean>>({
    Ahrena: false,
    "Barte Platform": false,
  });
  const [drafts, setDrafts] = useState<Record<ProjectName, Draft>>({
    Ahrena: { accounts: ["Ahrena Team", "Ahrena Ultra"], quota: true, transient: false },
    "Barte Platform": { accounts: ["Barte Team", "Barte Ultra"], quota: true, transient: false },
  });
  const [notice, setNotice] = useState(
    gt`Escolha as contas e a ordem para simular uma recuperação.`,
  );
  const draft = drafts[project];
  const prefix = project === "Ahrena" ? "Ahrena" : "Barte";
  const available = [`${prefix} Team`, `${prefix} Ultra`, `${prefix} Codex`];
  const updateDraft = (patch: Partial<Draft>) => {
    setDrafts({ ...drafts, [project]: { ...draft, ...patch } });
    setNotice(gt`Configuração da simulação atualizada. Nenhuma conta real foi alterada.`);
  };

  return (
    <SettingsSection
      id="project-provider-wireframe"
      title={gt`Contas por projeto`}
      description={gt`Protótipo para aprovação • dados fictícios • nenhuma execução ou cobrança`}
    >
      <SettingsRow
        title={gt`Ativar em Labs`}
        description={
          enabled
            ? gt`A política está ativa apenas nesta simulação. Desativar mantém suas escolhas.`
            : gt`Desativado. As contas, a ordem e os motivos escolhidos continuam guardados nesta simulação.`
        }
        control={
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label={gt`Ativar contas por projeto na simulação`}
          />
        }
      />
      <SettingsRow
        title={gt`Projeto`}
        description={gt`Cada projeto mantém sua própria lista de contas permitidas.`}
      >
        <div className="mt-3 flex flex-wrap gap-2">
          {(["Ahrena", "Barte Platform"] as const).map((name) => (
            <Button
              key={name}
              size="sm"
              variant={project === name ? "default" : "outline"}
              aria-pressed={project === name}
              onClick={() => {
                setProject(name);
                setNotice(gt`Projeto selecionado. As escolhas do outro projeto foram preservadas.`);
              }}
            >
              {name}
            </Button>
          ))}
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt`Contas permitidas`}
        description={gt`Selecione somente as contas que este projeto pode usar. Codex exige seleção explícita.`}
      >
        <div className="mt-3 space-y-3">
          {available.map((account) => (
            <div key={account} className="flex items-center justify-between gap-4">
              <span className="text-sm">{account}</span>
              <Switch
                checked={draft.accounts.includes(account)}
                disabled={!enabled}
                aria-label={gt`Permitir ${account}`}
                onCheckedChange={(checked) =>
                  updateDraft({
                    accounts: checked
                      ? [...draft.accounts, account]
                      : draft.accounts.filter((item) => item !== account),
                  })
                }
              />
            </div>
          ))}
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt`Ordem de preferência`}
        description={gt`A primeira conta é a preferida. A próxima só pode assumir se for elegível para assinatura, sem gastos extras.`}
      >
        <ol className="mt-3 space-y-2">
          {draft.accounts.map((account, index) => (
            <li
              key={account}
              className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2"
            >
              <span className="text-sm">
                <span className="mr-3 text-muted-foreground">{index + 1}</span>
                {account}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={!enabled || index === 0}
                aria-label={gt`Priorizar ${account}`}
                onClick={() =>
                  updateDraft({
                    accounts: [account, ...draft.accounts.filter((item) => item !== account)],
                  })
                }
              >
                <ArrowUpIcon aria-hidden /> <T>Priorizar</T>
              </Button>
            </li>
          ))}
        </ol>
        {draft.accounts.length === 0 && (
          <p className="mt-3 text-sm text-muted-foreground">
            <T>Nenhuma conta permitida. O projeto aguardará sua escolha.</T>
          </p>
        )}
      </SettingsRow>
      <SettingsRow
        title={gt`Franquia da assinatura esgotada`}
        description={gt`Considerar a próxima conta permitida quando o provedor confirmar o esgotamento.`}
        control={
          <Switch
            checked={draft.quota}
            disabled={!enabled}
            onCheckedChange={(quota) => updateDraft({ quota })}
            aria-label={gt`Recuperar por franquia esgotada`}
          />
        }
      />
      <SettingsRow
        title={gt`Instabilidade temporária`}
        description={gt`Considerar outra conta após falhas transitórias confirmadas. Até duas trocas por recuperação.`}
        control={
          <Switch
            checked={draft.transient}
            disabled={!enabled}
            onCheckedChange={(transient) => updateDraft({ transient })}
            aria-label={gt`Recuperar por instabilidade`}
          />
        }
      />
      <SettingsRow
        title={gt`Continuidade e controle`}
        description={gt`O agente e o objetivo permanecem os mesmos. Limite de contexto exige seu pedido explícito de handoff. Parar, recusar ou ter uma operação de resultado incerto bloqueia a retomada.`}
      >
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!enabled}
            onClick={() => {
              if (stopped[project]) return;
              const next = draft.accounts[1];
              setNotice(
                !draft.quota
                  ? gt`Aguardar ação manual: recuperação por franquia está desativada.`
                  : next
                    ? gt`Simulação: ${next} é a próxima candidata. Retomada bloqueada: assinatura sem gastos extras e continuidade ainda precisam ser verificadas.`
                    : gt`Aguardar ação manual: não há outra conta permitida.`,
              );
            }}
          >
            <T>Simular franquia esgotada</T>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!enabled}
            onClick={() => setStopped({ ...stopped, [project]: true })}
          >
            <T>Simular Parar</T>
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!enabled || !stopped[project]}
            onClick={() => {
              setStopped({ ...stopped, [project]: false });
              setNotice(gt`Nova simulação iniciada. As contas e prioridades foram preservadas.`);
            }}
          >
            <T>Iniciar nova simulação</T>
          </Button>
        </div>
        <p role="status" className="mt-3 rounded-md bg-muted/40 px-3 py-3 text-sm leading-relaxed">
          {stopped[project]
            ? gt`Retomada bloqueada após Parar. Inicie uma nova simulação para continuar.`
            : notice}
        </p>
      </SettingsRow>
    </SettingsSection>
  );
}
