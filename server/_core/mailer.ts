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
