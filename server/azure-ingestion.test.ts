import { describe, expect, it, vi } from "vitest";

vi.mock("./azureDevOps-improved", () => ({}));
vi.mock("./knowledge-db", () => ({}));
vi.mock("./_core/ingestion", () => ({ ingestTextContent: vi.fn() }));

import { buildWiql, wiqlString, workItemToText } from "./_core/azure-ingestion";

describe("wiqlString", () => {
  it("escapa aspas simples", () => {
    expect(wiqlString("D'Ávila")).toBe("'D''Ávila'");
  });
});

describe("buildWiql", () => {
  it("filtra pelo projeto, ignora tasks/testes e removidos", () => {
    const q = buildWiql("Loja", {});
    expect(q).toContain("[System.TeamProject] = 'Loja'");
    expect(q).toContain("'Task'");
    expect(q).toContain("'Test Case'");
    expect(q).toContain("[System.State] <> 'Removed'");
    expect(q).not.toContain("AreaPath");
    expect(q).toMatch(/ORDER BY \[System\.ChangedDate\] DESC$/);
  });

  it("aplica área e iteração quando informadas", () => {
    const q = buildWiql("Loja", { areaPath: " Loja\\Pagamentos ", iterationPath: "Loja\\Sprint 10" });
    expect(q).toContain("[System.AreaPath] UNDER 'Loja\\Pagamentos'");
    expect(q).toContain("[System.IterationPath] UNDER 'Loja\\Sprint 10'");
  });
});

describe("workItemToText", () => {
  it("monta título, metadados e seções sem HTML", () => {
    const text = workItemToText({
      id: 42,
      fields: {
        "System.WorkItemType": "User Story",
        "System.Title": "Pagar com Pix",
        "System.State": "Active",
        "System.Parent": 7,
        "Microsoft.VSTS.Scheduling.StoryPoints": 5,
        "System.Description": "<div>Como cliente quero <b>pagar com Pix</b></div>",
        "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>QR code gerado</li></ul>",
      },
    });
    expect(text.split("\n")[0]).toBe("# User Story #42: Pagar com Pix");
    expect(text).toContain("Estado: Active");
    expect(text).toContain("Item pai: #7");
    expect(text).toContain("Story points: 5");
    expect(text).toContain("## Descrição");
    expect(text).toContain("pagar com Pix");
    expect(text).toContain("QR code gerado");
    expect(text).not.toMatch(/<[a-z]/i);
    expect(text).not.toContain("Passos para reproduzir");
  });
});
