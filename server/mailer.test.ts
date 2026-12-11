import { describe, expect, it } from "vitest";
import { formatMailFrom, renderEmail } from "./_core/mailer";

describe("formatMailFrom", () => {
  it("coloca o nome do Story Teller quando só vem o email", () => {
    expect(formatMailFrom(" no-reply@storytellerboard.com ")).toBe("Story Teller <no-reply@storytellerboard.com>");
  });

  it("mantém o remetente que já tem nome", () => {
    expect(formatMailFrom("Story Teller <no-reply@storytellerboard.com>")).toBe(
      "Story Teller <no-reply@storytellerboard.com>"
    );
  });
});

describe("renderEmail", () => {
  it("monta o modelo com título, botão e link, escapando o que vem de fora", () => {
    const html = renderEmail({
      title: "Bem-vindo <script>",
      preheader: "Convite",
      paragraphs: ["Olá <strong>Ana</strong>"],
      cta: { label: "Criar conta", url: "https://storytellerboard.com/register?invite=a&b=1" },
      note: "Ignore se não foi você.",
    });
    expect(html).toContain('lang="pt-BR"');
    expect(html).toContain("<h1");
    expect(html).toContain("Bem-vindo &lt;script&gt;");
    expect(html).toContain("Olá <strong>Ana</strong>");
    expect(html).toContain("Criar conta");
    expect(html).toContain("https://storytellerboard.com/register?invite=a&amp;b=1");
    expect(html).toContain('role="presentation"');
  });
});
