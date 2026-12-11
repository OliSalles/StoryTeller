import { Resend } from "resend";
import { ENV } from "./env";

export function isMailConfigured(): boolean {
  return Boolean(ENV.resendApiKey && ENV.mailFrom);
}

/** Resend exige "Nome <email@dominio>". Se MAIL_FROM já vier assim, usa como está. */
export function formatMailFrom(mailFrom: string): string {
  const value = mailFrom.trim();
  if (value.includes("<") && value.includes(">")) return value;
  return `Story Teller <${value}>`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** HTML de email transacional. `paragraphs` já vem com o HTML seguro (textos do usuário escapados). */
export function renderEmail(options: {
  title: string;
  preheader: string;
  paragraphs: string[];
  cta: { label: string; url: string };
  note?: string;
}): string {
  const title = escapeHtml(options.title);
  const preheader = escapeHtml(options.preheader);
  const href = escapeHtml(options.cta.url);
  const label = escapeHtml(options.cta.label);
  const body = options.paragraphs.map((p) => `<p style="margin:0 0 14px;">${p}</p>`).join("");
  const note = options.note
    ? `<p style="margin:16px 0 0;font-size:13px;line-height:1.5;color:#6b7280;">${options.note}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="pt-BR" dir="ltr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background:#eef2f6;">
  <div lang="pt-BR" dir="ltr" style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${preheader}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eef2f6;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border:1px solid #e6e8ec;border-radius:16px;">
          <tr>
            <td style="height:6px;background:#0078d4;border-radius:16px 16px 0 0;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:28px 32px 0;">
              <p style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:13px;letter-spacing:0.16em;text-transform:uppercase;color:#0078d4;font-weight:700;">Story Teller</p>
              <h1 style="margin:12px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:24px;line-height:1.3;color:#111827;">${title}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 0;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#374151;">
              ${body}
              ${note}
            </td>
          </tr>
          <tr>
            <td style="padding:8px 32px 8px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td bgcolor="#0078d4" style="border-radius:8px;">
                    <a href="${href}" style="display:inline-block;padding:12px 22px;font-family:Arial,Helvetica,sans-serif;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;">${label}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 32px 28px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5;color:#6b7280;">
              Se o botão não funcionar, copie este link:<br>
              <a href="${href}" style="color:#0078d4;word-break:break-all;">${href}</a>
            </td>
          </tr>
        </table>
        <p style="margin:16px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#9ca3af;">Story Teller</p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Envia pelo Resend. Sem RESEND_API_KEY ou MAIL_FROM só registra no console.
 * A chave de idempotência evita email duplicado se a mesma tentativa for refeita em 24h.
 */
export async function sendMail(msg: {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
}): Promise<boolean> {
  if (!isMailConfigured()) {
    console.log(`[Mail] Resend não configurado (RESEND_API_KEY e MAIL_FROM). Email para ${msg.to} não enviado:\n${msg.text}`);
    return false;
  }
  const resend = new Resend(ENV.resendApiKey);
  const { data, error } = await resend.emails.send(
    {
      from: formatMailFrom(ENV.mailFrom),
      to: [msg.to],
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    },
    { idempotencyKey: msg.idempotencyKey.slice(0, 256) }
  );
  if (error) {
    console.error(`[Mail] Falha ao enviar "${msg.subject}" para ${msg.to}: ${error.message}`);
    return false;
  }
  console.log(`[Mail] "${msg.subject}" enviado para ${msg.to} (${data?.id})`);
  return true;
}
