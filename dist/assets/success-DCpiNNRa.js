import{supabase as l}from"./supabase-client-C6k_0gaw.js";const s=new URLSearchParams(window.location.search),r=s.get("id"),d=document.getElementById("ticket-card");async function m(){if(!r){a(null);return}try{let t=null;for(let n=0;n<5;n++){const{data:e}=await l.from("tickets").select("*, events(title, event_date, location)").eq("payment_id",r).limit(1);if(e&&e.length>0){t=e[0];break}await new Promise(o=>setTimeout(o,2e3))}a(t)}catch(t){console.error("Erreur:",t),a(null)}}function a(t){if(!t){d.style.display="none";return}d.style.display="block",window.currentTicket=t,window.currentEvent=t.events,document.getElementById("ticket-event").textContent=t.events.title,document.getElementById("ticket-time").textContent=new Date(t.events.event_date).toLocaleString("fr-FR"),document.getElementById("ticket-type").textContent=t.ticket_type,document.getElementById("ticket-price").textContent=`${t.amount.toLocaleString("fr-FR")} FCFA`,document.getElementById("ticket-ref").textContent=t.ticket_ref,document.getElementById("ticket-holder").textContent=t.holder_name;const n=document.getElementById("ticket-qr-canvas");t.qr_data&&QRCode.toCanvas(n,t.qr_data,{width:110,margin:1,color:{dark:"#0F0A1E",light:"#FFFFFF"}},function(e){e&&console.error(e)}),document.getElementById("email-status").textContent="Envoyé par email",setTimeout(c,500)}function c(){const t=["#7C3AED","#A78BFA","#F59E0B","#10B981","#EC4899"];for(let n=0;n<60;n++){const e=document.createElement("div");e.className="confetti";const o=6+Math.random()*8;e.style.cssText=`
        left: ${Math.random()*100}vw;
        top: -20px;
        width: ${o}px;
        height: ${o}px;
        background: ${t[Math.floor(Math.random()*t.length)]};
        border-radius: ${Math.random()>.5?"50%":"2px"};
        animation: confetti-fall ${2+Math.random()*3}s ease-in ${Math.random()*1.5}s forwards;
        opacity: 0.9;
        transform: rotate(${Math.random()*360}deg);
      `,document.body.appendChild(e),setTimeout(()=>e.remove(),6e3)}}const i=document.createElement("style");i.textContent=`
    @keyframes confetti-fall {
      0%   { transform: translateY(0) rotate(0deg);    opacity: 1; }
      100% { transform: translateY(100vh) rotate(720deg); opacity: 0; }
    }
  `;document.head.appendChild(i);setTimeout(c,1200);m();
