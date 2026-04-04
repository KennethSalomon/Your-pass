import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { createHmac } from 'https://deno.land/std@0.168.0/node/crypto.ts';
import { Resend } from 'https://esm.sh/resend@2.0.0';
import { jsPDF } from "https://esm.sh/jspdf@2.5.1";
import QRCode from "https://esm.sh/qrcode@1.5.3";

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const FEDAPAY_WEBHOOK_SECRET = Deno.env.get('FEDAPAY_WEBHOOK_SECRET') || '';
const SIGNATURE_SECRET = Deno.env.get('SIGNATURE_SECRET') || 'fallback_dev_secret_key';
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') || '';

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const resend = new Resend(RESEND_API_KEY);

// Helper function to generate PDF Buffer
async function generateTicketPDF(ticket: any, event: any) {
  const doc = new jsPDF();
  
  // Background & Styles
  doc.setFillColor(15, 10, 30); // Dark background
  doc.rect(0, 0, 210, 297, 'F');
  
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(24);
  doc.text('YourPass Billet', 105, 30, { align: 'center' });
  
  doc.setFontSize(16);
  doc.setTextColor(167, 139, 250); // accent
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

  // Generate QR Code data URI
  const qrDataUri = await QRCode.toDataURL(ticket.qr_data, { margin: 1, width: 100 });
  doc.addImage(qrDataUri, 'PNG', 110, 80, 80, 80);

  doc.setFontSize(10);
  doc.setTextColor(150, 150, 150);
  doc.text("Ce billet est scanné à l'entrée. Ne le partagez pas.", 105, 280, { align: 'center' });

  // Get buffer
  const base64Str = doc.output('datauristring').split(',')[1];
  return base64Str;
}

serve(async (req: any) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const signature = req.headers.get('x-fedapay-signature');
    const bodyText = await req.text();

    if (!signature) {
        return new Response('Missing Signature', { status: 401 });
    }

    if (FEDAPAY_WEBHOOK_SECRET) {
      const hmac = createHmac('sha256', FEDAPAY_WEBHOOK_SECRET).update(bodyText).digest('hex');
      if (hmac !== signature) {
        console.error('Invalid signature detected');
        return new Response('Unauthorized: Invalid Signature', { status: 401 });
      }
    } else {
        console.warn('FEDAPAY_WEBHOOK_SECRET not configured. Accepting all payloads. DO NOT USE IN PRODUCTION.');
    }

    const payload = JSON.parse(bodyText);
    const eventType = payload.entity.name;
    const transaction = payload.entity.custom_metadata || payload.entity.transaction; 
    const fedapayTransactionId = transaction?.id?.toString();

    if (eventType !== 'transaction.approved') {
      return new Response(JSON.stringify({ message: "Ignored event" }), { status: 200 });
    }

    // 1. FRESHNESS CHECK (P0 Anti-Replay)
    const eventTime = new Date(payload.created_at).getTime();
    const now = Date.now();
    const drift = Math.abs(now - eventTime);
    if (drift > 5 * 60 * 1000) {
      console.error(`Rejected stale webhook: drift ${drift}ms`);
      return new Response('Stale Webhook', { status: 403 });
    }

    // 2. ATOMIC IDEMPOTENCE (P0 Anti-Double-Charge)
    // Update only if pending. This is atomic.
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
      // If error is not found, it means it's already paid or cancelled
      if (updateErr.code === 'PGRST116') {
        console.warn(`Order already processed or not pending: ${fedapayTransactionId}`);
        return new Response('Already processed', { status: 200 });
      }
      throw updateErr;
    }

    const order = updatedOrder;

    const ticketsToCreate = [];
    const attachments = [];

    for (let i = 0; i < order.quantity; i++) {
        const ticketRef = `YP-${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Date.now().toString().slice(-4)}`;
        
        const payloadToSign = `${ticketRef}:${order.id}`;
        const hmacSig = createHmac('sha256', SIGNATURE_SECRET).update(payloadToSign).digest('hex');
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

        // Build PDF for this ticket
        const pdfBase64 = await generateTicketPDF(newTicket, order.events);
        attachments.push({
            filename: `Billet-${ticketRef}.pdf`,
            content: pdfBase64,
        });
    }

    const { error: insertErr } = await supabase.from('tickets').insert(ticketsToCreate);
    if (insertErr) throw insertErr;

    // Send email using Resend
    if (RESEND_API_KEY && RESEND_API_KEY !== 're_123456789_placeholder') {
        const subject = `Vos billets pour ${order.events.title}`;
        const html = `
          <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; color: #333;">
            <h2 style="color: #7C3AED;">Votre commande est confirmée 🎉</h2>
            <p>Bonjour ${order.customer_name},</p>
            <p>Merci pour votre achat ! Vous trouverez ci-joint vos <strong>${order.quantity} billet(s)</strong> pour l'événement <strong>${order.events.title}</strong>.</p>
            <p>N'oubliez pas de présenter le QR code présent sur votre billet PDF au moment du contrôle d'entrée.</p>
            <hr style="border: 0; border-top: 1px solid #eaeaea; margin: 20px 0;" />
            <p style="font-size: 12px; color: #888;">Ceci est un email automatique de YourPass. Conservez vos billets en lieu sûr.</p>
          </div>
        `;

        await resend.emails.send({
            from: 'YourPass <billetterie@yourpass.bj>',
            to: [order.customer_email],
            subject: subject,
            html: html,
            attachments: attachments
        });
    } else {
        console.warn("RESEND_API_KEY non configurée réellement. Email ignoré.");
    }

    return new Response(JSON.stringify({ success: true, generatedTickets: ticketsToCreate.length }), {
      headers: { 'Content-Type': 'application/json' },
    });

  } catch (error: any) {
    console.error('Webhook error:', error.message);
    return new Response(JSON.stringify({ error: error.message }), { status: 400 });
  }
});
