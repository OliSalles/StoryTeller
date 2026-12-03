/**
 * Importa work items (User Stories, Features, Épicos, Bugs...) de um projeto do Azure DevOps
 * para a base de conhecimento da empresa, usando a conexão Azure DevOps da empresa.
 */
import * as azure from "../azureDevOps-improved";
import * as knowledgeDb from "../knowledge-db";
import { ingestTextContent } from "./ingestion";
import { htmlToText } from "./miro-ingestion";

export type AzureSourceMetadata = {
  kind: "azure";
  projectId: number;
  projectName?: string;
  areaPath?: string | null;
  iterationPath?: string | null;
  maxItems?: number;
};

/** Tipos que não descrevem o produto (execução e testes) */
const IGNORED_TYPES = [
  "Task",
  "Test Case",
  "Test Plan",
  "Test Suite",
  "Shared Steps",
  "Shared Parameter",
  "Code Review Request",
  "Code Review Response",
  "Feedback Request",
  "Feedback Response",
];

export const DEFAULT_MAX_ITEMS = 1000;
const BATCH_SIZE = 200;

/** Escapa aspas simples para literais WIQL */
export function wiqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function buildWiql(project: string, meta: Pick<AzureSourceMetadata, "areaPath" | "iterationPath">): string {
  const where = [
    `[System.TeamProject] = ${wiqlString(project)}`,
    `[System.WorkItemType] NOT IN (${IGNORED_TYPES.map(wiqlString).join(", ")})`,
    `[System.State] <> 'Removed'`,
  ];
  if (meta.areaPath?.trim()) where.push(`[System.AreaPath] UNDER ${wiqlString(meta.areaPath.trim())}`);
  if (meta.iterationPath?.trim()) where.push(`[System.IterationPath] UNDER ${wiqlString(meta.iterationPath.trim())}`);
  return `SELECT [System.Id] FROM WorkItems WHERE ${where.join(" AND ")} ORDER BY [System.ChangedDate] DESC`;
}

type WorkItem = { id: number; fields: Record<string, unknown> };

/** Texto do work item que vai para a base */
export function workItemToText(item: WorkItem): string {
  const f = item.fields;
  const str = (key: string) => {
    const v = f[key];
    return v === undefined || v === null || v === "" ? "" : String(v);
  };
  const lines = [`# ${str("System.WorkItemType") || "Work item"} #${item.id}: ${str("System.Title")}`];
  const meta: Array<[string, string]> = [
    ["Estado", str("System.State")],
    ["Área", str("System.AreaPath")],
    ["Iteração", str("System.IterationPath")],
    ["Item pai", str("System.Parent") ? `#${str("System.Parent")}` : ""],
    ["Prioridade", str("Microsoft.VSTS.Common.Priority")],
    ["Story points", str("Microsoft.VSTS.Scheduling.StoryPoints") || str("Microsoft.VSTS.Scheduling.Effort")],
    ["Tags", str("System.Tags")],
  ];
  for (const [label, value] of meta) if (value) lines.push(`${label}: ${value}`);

  const sections: Array<[string, string]> = [
    ["Descrição", htmlToText(f["System.Description"])],
    ["Critérios de aceite", htmlToText(f["Microsoft.VSTS.Common.AcceptanceCriteria"])],
    ["Passos para reproduzir", htmlToText(f["Microsoft.VSTS.TCM.ReproSteps"])],
  ];
  for (const [title, body] of sections) if (body) lines.push("", `## ${title}`, body);
  return lines.join("\n");
}

async function azureFetch<T>(url: string, pat: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${Buffer.from(`:${pat}`).toString("base64")}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 401 || res.status === 403) {
      throw new Error("O Azure DevOps recusou o acesso. Confira o token (PAT) da empresa e a permissão de leitura de Work Items.");
    }
    if (res.status === 404) {
      throw new Error("Projeto não encontrado no Azure DevOps. Confira a organização e o nome do projeto.");
    }
    throw new Error(`Azure DevOps respondeu ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json() as Promise<T>;
}

export async function ingestAzureWorkItems(
  sourceId: number,
  companyId: number,
  meta: AzureSourceMetadata,
  onProgress?: (current: number, total: number) => void
): Promise<void> {
  const credentials = await azure.getCredentials(companyId);
  if (!credentials?.pat) throw new Error("A empresa não tem conexão com o Azure DevOps configurada.");
  const project = await azure.getCompanyProject(companyId, meta.projectId);
  if (!project) throw new Error("O projeto do Azure DevOps desta fonte não existe mais na empresa.");

  const pat = azure.revealPat(credentials.pat);
  const org = encodeURIComponent(credentials.organization);
  const proj = encodeURIComponent(project.name);
  const max = Math.min(Math.max(meta.maxItems ?? DEFAULT_MAX_ITEMS, 1), 5000);

  const wiql = await azureFetch<{ workItems?: Array<{ id: number }> }>(
    `https://dev.azure.com/${org}/${proj}/_apis/wit/wiql?$top=${max}&api-version=7.0`,
    pat,
    { query: buildWiql(project.name, meta) }
  );
  const ids = (wiql.workItems ?? []).map((w) => w.id).slice(0, max);
  console.log(`[AzureIngestion] source=${sourceId} projeto="${project.name}" work items=${ids.length}`);
  if (ids.length === 0) throw new Error("Nenhum work item encontrado com esses filtros.");

  await knowledgeDb.updateKnowledgeSource(sourceId, { totalChunks: ids.length });

  let processed = 0;
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = await azureFetch<{ value?: WorkItem[] }>(
      `https://dev.azure.com/${org}/${proj}/_apis/wit/workitemsbatch?api-version=7.0`,
      pat,
      { ids: ids.slice(i, i + BATCH_SIZE), errorPolicy: "Omit" }
    );
    for (const item of batch.value ?? []) {
      if (!item?.fields) continue;
      const f = item.fields;
      await ingestTextContent(sourceId, companyId, workItemToText(item), {
        fileType: "azure_work_item",
        workItemId: item.id,
        workItemType: f["System.WorkItemType"] ?? null,
        state: f["System.State"] ?? null,
        title: f["System.Title"] ?? null,
        url: `https://dev.azure.com/${org}/${proj}/_workitems/edit/${item.id}`,
      });
      processed++;
      onProgress?.(processed, ids.length);
    }
    await knowledgeDb.updateKnowledgeSource(sourceId, { processedChunks: processed });
  }
  console.log(`[AzureIngestion] source=${sourceId} concluído: ${processed} work items`);
}
