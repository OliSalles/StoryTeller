import { describe, expect, it } from "vitest";
import { conversationToMarkdown, exportFileName } from "../shared/chat-export";

describe("conversationToMarkdown", () => {
  it("lista perguntas, respostas e fontes sem repetir", () => {
    const md = conversationToMarkdown(
      "Incentivo comercial",
      [
        { role: "user", content: "O que é incentivo comercial?" },
        {
          role: "assistant",
          content: "É um benefício pago ao vendedor.\n",
          citations: [
            { index: 1, sourceId: 1, sourceName: "Manual.pdf" },
            { index: 2, sourceId: 1, sourceName: "Manual.pdf" },
            { index: 3, sourceId: 2, sourceName: "repo", filePath: "src/a.ts", startLine: 10, endLine: 20, url: "https://x/a.ts#L10" },
          ],
        },
      ],
      new Date(2026, 0, 2, 3, 4)
    );
    expect(md.startsWith("# Incentivo comercial\n")).toBe(true);
    expect(md).toContain("### Você\n\nO que é incentivo comercial?");
    expect(md).toContain("### Assistente\n\nÉ um benefício pago ao vendedor.");
    expect(md.match(/- Manual\.pdf/g)).toHaveLength(1);
    expect(md).toContain("- [repo: src/a.ts:10-20](https://x/a.ts#L10)");
  });
});

describe("exportFileName", () => {
  it("remove acentos e símbolos", () => {
    expect(exportFileName("Ação: Pedido / Aprovação?", "md")).toBe("acao-pedido-aprovacao.md");
    expect(exportFileName("???", "pdf")).toBe("conversa.pdf");
  });
});
