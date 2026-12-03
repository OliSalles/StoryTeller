export type ExportCitation = {
  index: number;
  sourceId: number;
  sourceName: string;
  filePath?: string | null;
  startLine?: number | null;
  endLine?: number | null;
  url?: string | null;
};

export type ExportMessage = { role: string; content: string; citations?: ExportCitation[] | null };

/** Fontes de uma resposta, uma linha por fonte/arquivo, sem repetir */
function sourceLines(citations: ExportCitation[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const c of citations) {
    const lineRange = c.filePath && c.startLine ? `:${c.startLine}${c.endLine && c.endLine !== c.startLine ? `-${c.endLine}` : ""}` : "";
    const label = c.filePath ? `${c.sourceName}: ${c.filePath}${lineRange}` : c.sourceName;
    if (seen.has(label)) continue;
    seen.add(label);
    lines.push(c.url ? `- [${label}](${c.url})` : `- ${label}`);
  }
  return lines;
}

export function conversationToMarkdown(title: string, messages: ExportMessage[], exportedAt = new Date()): string {
  const out = [`# ${title}`, "", `_Exportado do Story Teller em ${exportedAt.toLocaleString("pt-BR")}_`];
  for (const msg of messages) {
    out.push("", "---", "", msg.role === "user" ? "### Você" : "### Assistente", "", msg.content.trim());
    if (msg.role !== "user" && msg.citations?.length) {
      out.push("", "**Fontes consultadas:**", ...sourceLines(msg.citations));
    }
  }
  return out.join("\n") + "\n";
}

/** Nome de arquivo seguro a partir do título da conversa */
export function exportFileName(title: string, ext: string): string {
  const base = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 60);
  return `${base || "conversa"}.${ext}`;
}
