import { describe, expect, it } from "vitest";
import { formatMailFrom } from "./_core/mailer";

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
