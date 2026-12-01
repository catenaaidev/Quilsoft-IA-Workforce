import PostalMime from 'postal-mime';
import { importarArchivo, type ResultadoImportacion } from './importar-correo';
import { Store } from './store';
import type { Bindings } from './types';

/**
 * Recepción de correos reenviados (Cloudflare Email Routing → este Worker), para cuando no hay
 * acceso de lectura al buzón por Microsoft Graph. El buzón exportorders tiene una regla de Outlook
 * que reenvía cada correo (idealmente "como adjunto") a una dirección secreta de la app.
 *
 * Seguridad:
 * - Solo se acepta si la dirección de destino contiene el token secreto EMAIL_INBOX_TOKEN.
 * - Solo se acepta si lo reenvía alguien de un dominio autorizado (EMAIL_ALLOWED_DOMAINS,
 *   por defecto catenazapata.com). El resto se rechaza.
 * - La app no responde ni reenvía nada: solo registra la orden, como "Importar correo".
 */
export interface CorreoEntrante { from: string; to: string; raw: Uint8Array; rechazar: (motivo: string) => void }

const dominio = (dir: string | null | undefined) => String(dir ?? '').trim().toLowerCase().split('@')[1]?.replace(/>$/, '') ?? '';

export async function recibirCorreoReenviado(env: Bindings, correo: CorreoEntrante): Promise<{ aceptado: boolean; motivo?: string; resultados: ResultadoImportacion[] }> {
  const token = env.EMAIL_INBOX_TOKEN?.trim();
  if (!token) { correo.rechazar('Recepción de correos no configurada'); return { aceptado: false, motivo: 'sin_token', resultados: [] }; }
  if (!correo.to.toLowerCase().includes(token.toLowerCase())) { correo.rechazar('Dirección desconocida'); return { aceptado: false, motivo: 'destino', resultados: [] }; }
  const permitidos = (env.EMAIL_ALLOWED_DOMAINS ?? 'catenazapata.com').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  const m = await PostalMime.parse(correo.raw, { rfc822Attachments: true });
  const reenviador = [correo.from, m.from?.address, m.sender?.address].find((d) => permitidos.includes(dominio(d)));
  if (!reenviador) {
    correo.rechazar('Remitente no autorizado');
    await new Store(env).audit('system', 'email.forward_rejected', 'mailbox', 'reenvio', { de: correo.from, encabezado: m.from?.address ?? null, asunto: String(m.subject ?? '').slice(0, 160) });
    return { aceptado: false, motivo: 'remitente', resultados: [] };
  }
  // "Reenviar como adjunto": el correo original del cliente viene entero como .eml.
  const originales = m.attachments.filter((a) => a.mimeType === 'message/rfc822' || /\.eml$/i.test(a.filename ?? ''));
  const resultados: ResultadoImportacion[] = [];
  if (originales.length) {
    for (const [i, a] of originales.entries()) {
      const bytes = typeof a.content === 'string' ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
      resultados.push(await importarArchivo(env, 'correo-reenviado', a.filename || `correo-reenviado-${i + 1}.eml`, bytes));
    }
  } else {
    // Reenvío común: se importa el correo reenviado tal cual (con sus adjuntos).
    resultados.push(await importarArchivo(env, 'correo-reenviado', `${String(m.subject || 'correo-reenviado').slice(0, 80)}.eml`, correo.raw));
  }
  await new Store(env).audit('system', 'email.forward_received', 'mailbox', 'reenvio', {
    reenviadoPor: reenviador, asunto: String(m.subject ?? '').slice(0, 160), comoAdjunto: originales.length > 0,
    resultados: resultados.map((r) => ({ archivo: r.archivo, estado: r.estado, orderId: r.orderId ?? null })),
  });
  return { aceptado: true, resultados };
}
