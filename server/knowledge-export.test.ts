import { describe, expect, it } from "vitest";
import { knowledgeBaseToMarkdown } from "../shared/knowledge-export";

describe("knowledgeBaseToMarkdown", () => {
  it("agrupa os trechos por fonte e mostra o arquivo", () => {
    const md = knowledgeBaseToMarkdown(
      "Ticket",
      [
        { id: 1, name: "Manual", type: "document", status: "completed" },
        { id: 2, name: "Repo", type: "code_repo", status: "completed", sourceUrl: "https://github.com/org/repo" },
      ],
      [
        { sourceId: 2, chunkIndex: 0, content: "function pagar() {}", metadata: { filePath: "src/pix.ts" } },
        { sourceId: 1, chunkIndex: 1, content: "Segunda parte" },
        { sourceId: 1, chunkIndex: 0, content: "Primeira parte" },
      ],
      new Date(2026, 11, 28, 14, 0)
    );
    expect(md).toContain("# Base de conhecimento — Ticket");
    expect(md.indexOf("Primeira parte")).toBeLessThan(md.indexOf("Segunda parte"));
    expect(md).toContain("### Trecho 1 — src/pix.ts");
    expect(md).toContain("Endereço: https://github.com/org/repo");
  });
});
