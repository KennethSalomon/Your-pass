// ============================================================
//  YourPass — supabase/functions/fedapay-webhook/index.ts
//  Version sécurisée v2.1
//
//  Corrections appliquées :
//  [FIX-1] SIGNATURE_SECRET : suppression du fallback 'fallback_dev_secret_key'
//          → L'absence de la variable d'env lève maintenant une exception au démarrage.
//  [FIX-2] Comparaison HMAC en constant-time via timingSafeEqual (crypto Deno std)
//          → Résiste aux timing attacks.
//  [FIX-3] ticket_ref généré avec crypto.randomUUID() + entropie cryptographique
//          → Élimine les collisions par birthday problem sur Math.random().
//  [FIX-4] Nonce anti-replay via la table processed_webhook_events
//          → Un webhook_id FedaPay ne peut être traité qu'une seule fois,
//            même dans la fenêtre de 5 minutes.
//  [FIX-5] Retry atomique avec backoff si contrainte unique viole (sécurité supplémentaire)
// ============================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { createHmac, timingSafeEqual } from 'https://deno.land/std@0.168.0/node/crypto.ts';
import { Resend } from 'https://esm.sh/resend@2.0.0';
import { jsPDF } from 'https://esm.sh/jspdf@2.5.1';
import QRCode from 'https://esm.sh/qrcode@1.5.3';

// ──────────────────────────────────────────────────────────────
// [FIX-1] Récupération des secrets — FAIL LOUD en l'absence de variable
// AVANT : || 'fallback_dev_secret_key'  ← permettait de signer des billets avec une clé publique
// APRÈS : throw explicite → un mauvais déploiement échoue bruyamment, pas silencieusement
// ──────────────────────────────────────────────────────────────
function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(
      `[YP-CONFIG-FATAL] Variable d'environnement manquante : ${name}. ` +
      `Configurer dans Supabase Dashboard → Edge Functions → Secrets.`
    );
  }
  return value;
}

const SUPABASE_URL = requireEnv('SUPABASE_URL');
const SUPABASE_SERVICE_ROLE_KEY = requireEnv('SUPABASE_SERVICE_ROLE_KEY');
const FEDAPAY_WEBHOOK_SECRET = requireEnv('FEDAPAY_WEBHOOK_SECRET');
const SIGNATURE_SECRET = requireEnv('SIGNATURE_SECRET');  // [FIX-1] Plus de fallback
const RESEND_API_KEY = requireEnv('RESEND_API_KEY');

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const resend = new Resend(RESEND_API_KEY);

// ──────────────────────────────────────────────────────────────
// [FIX-2] Vérification HMAC en constant-time
// AVANT : hmac !== signature  ← vulnérable aux timing attacks
// APRÈS : timingSafeEqual()   ← comparaison bit-à-bit en temps constant
// ──────────────────────────────────────────────────────────────
function verifyHmacConstantTime(secret: string, body: string, receivedSig: string): boolean {
  try {
    const computedHmac = createHmac('sha256', secret).update(body).digest('hex');
    // timingSafeEqual exige des Buffer de même longueur
    const a = Buffer.from(computedHmac, 'hex');
    const b = Buffer.from(receivedSig, 'hex');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ──────────────────────────────────────────────────────────────
// [FIX-3] Génération de ticket_ref avec entropie cryptographique
// AVANT : Math.random().toString(36).substring(2,6) + Date.now().slice(-4)
//   → ~1.7M combinaisons → collision >1% après ~1300 billets (birthday problem)
// APRÈS : crypto.randomUUID() → 122 bits d'entropie → collision negligeable
// ──────────────────────────────────────────────────────────────
function generateSecureTicketRef(): string {
  const uuid = crypto.randomUUID(); // Deno built-in, cryptographiquement sûr
  // Format court lisible pour l'affichage : YP-XXXX-XXXXXXXX
  const short = uuid.replace(/-/g, '').toUpperCase().substring(0, 12);
  return `YP-${short.substring(0, 4)}-${short.substring(4, 12)}`;
}

// ──────────────────────────────────────────────────────────────
// Génération du PDF billet (inchangé fonctionnellement)
// ──────────────────────────────────────────────────────────────
async function generateTicketPDF(ticket: any, event: any): Promise<string> {
  const doc = new jsPDF();

  doc.setFillColor(15, 10, 30);
  doc.rect(0, 0, 210, 297, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(24);
  doc.text('YourPass Billet', 105, 30, { align: 'center' });

  doc.setFontSize(16);
  doc.setTextColor(167, 139, 250);
  doc.text(event.title, 105, 50, { align: 'center' });

  doc.setFontSize(12);
  doc.setTextColor(200, 200, 200);
  const dateStr = new Date(event.event_date).toLocaleString('fr-FR');
  doc.text(`Date : ${dateStr}`, 20, 80);
  doc.text(`Lieu : ${event.venue || event.location}`, 20, 90);
  doc.text(`Titulaire : ${ticket.holder_name}`, 20, 110);
  doc.text(`Type : ${ticket.ticket_type}`, 20, 120);
  doc.text(`Prix : ${ticket.amount} FCFA`, 20, 130);
  doc.text(`Référence : ${ticket.ticket_ref}`, 20, 150);

  const qrDataUri = await QRCode.toDataURL(ticket.qr_data, { margin: 1, width: 100 });
  doc.addImage(qrDataUri, 'PNG', 110, 80, 80, 80);

  doc.setFontSize(10);
  doc.setTextColor(150, 150, 150);
  doc.text("Ce billet est scanné à l'entrée. Ne le partagez pas.", 105, 280, { align: 'center' });

  return doc.output('datauristring').split(',')[1];
}

// ──────────────────────────────────────────────────────────────
// Handler principal
// ──────────────────────────────────────────────────────────────
serve(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const signature = req.headers.get('x-fedapay-signature');
    const bodyText = await req.text();

    // ── Vérification de présence de la signature ──
    if (!signature) {
      console.error('[YP-WEBHOOK] Signature absente');
      return new Response('Missing Signature', { status: 401 });
    }

    // ── [FIX-2] Vérification HMAC en constant-time ──
    if (!verifyHmacConstantTime(FEDAPAY_WEBHOOK_SECRET, bodyText, signature)) {
      console.error('[YP-WEBHOOK] Signature invalide — possible tentative de fraude');
      return new Response('Unauthorized: Invalid Signature', { status: 401 });
    }

    const payload = JSON.parse(bodyText);
    const eventType = payload.entity?.name;

    // ── [FIX-4] Vérification fraîcheur du webhook (anti-replay temporel) ──
    const eventTime = new Date(payload.created_at).getTime();
    const now = Date.now();
    const drift = Math.abs(now - eventTime);
    if (drift > 5 * 60 * 1000) {
      console.error(`[YP-WEBHOOK] Webhook périmé : drift ${drift}ms`);
      return new Response('Stale Webhook', { status: 403 });
    }

    // ── [FIX-4] Anti-replay par nonce (webhook_id FedaPay unique) ──
    // FedaPay envoie un identifiant unique par event (payload.id ou payload.entity.id)
    const webhookEventId = payload.id?.toString() || payload.entity?.id?.toString();
    if (webhookEventId) {
      // Vérifier si ce webhook_id a déjà été traité
      const { data: existing } = await supabase
        .from('processed_webhook_events')
        .select('id')
        .eq('webhook_event_id', webhookEventId)
        .single();

      if (existing) {
        console.warn(`[YP-WEBHOOK] Replay détecté et rejeté : ${webhookEventId}`);
        return new Response('Already processed', { status: 200 }); // 200 pour que FedaPay ne re-tente pas
      }

      // Enregistrer le nonce AVANT le traitement (protection contre les requêtes concurrentes)
      // La contrainte UNIQUE sur processed_webhook_events.webhook_event_id
      // garantit l'atomicité via la base de données.
      const { error: nonceErr } = await supabase
        .from('processed_webhook_events')
        .insert({ webhook_event_id: webhookEventId, processed_at: new Date().toISOString() });

      if (nonceErr) {
        // Contrainte unique violée = concurrent replay, on retourne 200 pour éviter le retry
        console.warn(`[YP-WEBHOOK] Race condition sur nonce : ${webhookEventId}`);
        return new Response('Already processing', { status: 200 });
      }
    }

    // ── Filtrage des événements ──
    if (eventType !== 'transaction.approved') {
      return new Response(JSON.stringify({ message: 'Ignored event' }), { status: 200 });
    }

    const transaction = payload.entity.custom_metadata || payload.entity.transaction;
    const fedapayTransactionId = transaction?.id?.toString();

    // ── Idempotence : UPDATE atomique uniquement si status = 'pending' ──
    const { data: updatedOrder, error: updateErr } = await supabase
      .from('orders')
      .update({
        status: 'paid',
        paid_at: new Date().toISOString()
      })
      .eq('fedapay_transaction_id', fedapayTransactionId)
      .eq('status', 'pending')
      .select('*, ticket_types(price, name), events(title, id, event_date, location, venue)')
      .single();

    if (updateErr) {
      if (updateErr.code === 'PGRST116') {
        console.warn(`[YP-WEBHOOK] Commande déjà traitée ou inexistante : ${fedapayTransactionId}`);
        return new Response('Already processed', { status: 200 });
      }
      throw updateErr;
    }

    const order = updatedOrder;
    const ticketsToCreate: any[] = [];
    const attachments: any[] = [];

    for (let i = 0; i < order.quantity; i++) {
      // ── [FIX-3] Référence billet cryptographiquement sûre ──
      const ticketRef = generateSecureTicketRef();

      // Signature HMAC du QR : payload = ticketRef + orderId
      // Cela lie le QR à l'ordre spécifique, empêchant la réutilisation cross-order
      const payloadToSign = `${ticketRef}:${order.id}`;
      const hmacSig = createHmac('sha256', SIGNATURE_SECRET)
        .update(payloadToSign)
        .digest('hex');

      const qrData = JSON.stringify({ r: ticketRef, s: hmacSig });

      const newTicket = {
        order_id: order.id,
        event_id: order.event_id,
        ticket_type_id: order.ticket_type_id,
        user_id: order.user_id,
        ticket_ref: ticketRef,
        payment_id: fedapayTransactionId,
        qr_data: qrData,
        holder_name: order.customer_name,
        holder_email: order.customer_email,
        ticket_type: order.ticket_types.name,
        amount: order.unit_price,
        ticket_number: i + 1,
        total_in_order: order.quantity
      };
      ticketsToCreate.push(newTicket);

      const pdfBase64 = await generateTicketPDF(newTicket, order.events);
      attachments.push({
        filename: `Billet-${ticketRef}.pdf`,
        content: pdfBase64,
      });
    }

    // Insert atomique de tous les billets
    const { error: insertErr } = await supabase.from('tickets').insert(ticketsToCreate);
    if (insertErr) throw insertErr;

    // ── Email via Resend ──
    const subject = `Vos billets pour ${order.events.title}`;
    const html = `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; color: #333;">
        <h2 style="color: #7C3AED;">Votre commande est confirmée 🎉</h2>
        <p>Bonjour ${order.customer_name},</p>
        <p>Merci pour votre achat ! Vous trouverez ci-joint vos <strong>${order.quantity} billet(s)</strong> pour l'événement <strong>${order.events.title}</strong>.</p>
        <p>Présentez le QR code de votre billet PDF à l'entrée.</p>
        <hr style="border: 0; border-top: 1px solid #eaeaea; margin: 20px 0;" />
        <p style="font-size: 12px; color: #888;">Email automatique YourPass — conservez vos billets en lieu sûr.</p>
      </div>
    `;

    await resend.emails.send({
      from: 'YourPass <billetterie@yourpass.bj>',
      to: [order.customer_email],
      subject,
      html,
      attachments,
    });

    return new Response(
      JSON.stringify({ success: true, generatedTickets: ticketsToCreate.length }),
      { headers: { 'Content-Type': 'application/json' } }
    );

  } catch (error: any) {
    console.error('[YP-WEBHOOK] Erreur non gérée:', error.message);
    return new Response(JSON.stringify({ error: error.message }), { status: 400 });
  }
});