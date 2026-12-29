export type ExportSource = {
  id: number;
  name: string;
  type: string;
  status: string;
  sourceUrl?: string | null;
};

export type ExportChunk = {
  sourceId: number;
  chunkIndex: number;
  content: string;
  metadata?: unknown;
};

const TYPE_LABELS: Record<string, string> = {
  code_repo: "Repositório",
  document: "Documento",
  story: "Stories",
  miro_board: "Miro",
};

function chunkLabel(metadata: unknown): string {
  if (!metadata || typeof metadata !== "object") return "";
  const meta = metadata as Record<string, unknown>;
  const file = typeof meta.filePath === "string" ? meta.filePath : "";
  const title = typeof meta.title === "string" ? meta.title : "";
  const workItem = typeof meta.workItemId === "number" ? `#${meta.workItemId}` : "";
  return [file, workItem, title].filter(Boolean).join(" · ");
}

/** Markdown da base: uma seção por fonte, com o texto indexado de cada trecho. */
export function knowledgeBaseToMarkdown(
  companyName: string,
  sources: ExportSource[],
  chunks: ExportChunk[],
  exportedAt = new Date()
): string {
  const bySource = new Map<number, ExportChunk[]>();
  for (const chunk of chunks) {
    const list = bySource.get(chunk.sourceId) ?? [];
    list.push(chunk);
    bySource.set(chunk.sourceId, list);
  }

  const out = [
    `# Base de conhecimento — ${companyName}`,
    "",
    `_Exportado do Story Teller em ${exportedAt.toLocaleString("pt-BR")}_`,
    "",
    `${sources.length} fonte(s), ${chunks.length} trecho(s).`,
  ];

  for (const source of sources) {
    const sourceChunks = (bySource.get(source.id) ?? []).slice().sort((a, b) => a.chunkIndex - b.chunkIndex);
    out.push("", "---", "", `## ${source.name}`, "");
    out.push(`Tipo: ${TYPE_LABELS[source.type] ?? source.type}`);
    out.push(`Situação: ${source.status}`);
    if (source.sourceUrl) out.push(`Endereço: ${source.sourceUrl}`);
    if (sourceChunks.length === 0) {
      out.push("", "_Esta fonte ainda não tem texto indexado._");
      continue;
    }
    for (const chunk of sourceChunks) {
      const label = chunkLabel(chunk.metadata);
      out.push("", `### Trecho ${chunk.chunkIndex + 1}${label ? ` — ${label}` : ""}`, "", chunk.content.trim());
    }
  }

  return out.join("\n") + "\n";
}
