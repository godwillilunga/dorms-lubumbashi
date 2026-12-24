// Fonction Edge « notifier » : prévient le gérant (e-mail + WhatsApp) pour chaque nouvelle demande pas encore signalée.
// Secrets à définir dans Supabase > Edge Functions > Secrets :
//   RESEND_API_KEY  (clé gratuite sur resend.com)
//   NOTIF_EMAIL     (votre adresse e-mail = celle de votre compte Resend)
//   ADMIN_URL       (facultatif) lien vers votre page admin, ex. https://…/admin/
//   KAPSO_API_KEY   clé API du projet Kapso (envoi WhatsApp depuis le numéro de l'assistant)
// Numéro qui reçoit l'alerte WhatsApp : table reglages, clé « whatsapp_alerte » (chiffres seuls).
// Elle peut être appelée par n'importe qui sans danger : elle n'envoie que les demandes pas encore signalées, et seulement à vous.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const echap = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// ---------- WhatsApp (Kapso) ----------
const KAPSO = "https://api.kapso.ai/meta/whatsapp/v24.0/1485380234658848/messages";
const DECISION = "https://dormslubumbashi.com/decision/?d=";
const fdate = (d: string) => d.slice(0, 10).split("-").reverse().join("/");
// Un paramètre de modèle WhatsApp refuse les retours à la ligne, les tabulations et les longues suites d'espaces.
const param = (v: unknown, max = 120) => ({ type: "text", text: String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max) || "—" });

async function envoyerModele(cle: string, dest: string, name: string, components: unknown[]) {
  const rep = await fetch(KAPSO, {
    method: "POST",
    headers: { "X-API-Key": cle, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: dest, type: "template",
      template: { name, language: { code: "fr" }, components } }),
  });
  if (!rep.ok) console.error("Kapso", name, rep.status, await rep.text());
  return rep.ok;
}

// deno-lint-ignore no-explicit-any
async function alerterWhatsApp(cle: string, dest: string, r: any) {
  const ref = "DL-" + String(r.id).padStart(4, "0");
  const genre = /^\[[^\]]*(femme|woman)/i.test(r.message ?? "") ? " (femme)" : /^\[[^\]]*(homme|man)/i.test(r.message ?? "") ? " (homme)" : "";
  const nom = String(r.nom).slice(0, 80) + genre;
  const sejour = `${r.client === "etudiant" ? "étudiant" : "voyageur"}, du ${fdate(r.debut)} au ${fdate(r.fin)}`;
  const montant = r.montant != null ? Number(r.montant) + " $" : "—";
  if (await envoyerModele(cle, dest, "demande_reservation_site", [
    { type: "body", parameters: [param(ref), param(nom), param(r.telephone, 40), param(sejour), param(montant)] },
    { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: r.jeton_decision }] },
  ])) return true;
  // Secours (modèle pas encore approuvé par Meta) : ancien modèle d'alerte, avec le lien dans le texte.
  return await envoyerModele(cle, dest, "alerte_transfert_gerant", [
    { type: "body", parameters: [param(nom), param(r.telephone, 40),
      param(`Réservation ${ref}, ${sejour}, ${montant}. Approuver ou refuser : ${DECISION}${r.jeton_decision}`, 300)] },
  ]);
}

Deno.serve(async () => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const cle = Deno.env.get("RESEND_API_KEY"), dest = Deno.env.get("NOTIF_EMAIL");
  const cleWa = Deno.env.get("KAPSO_API_KEY");
  const { data: reg } = await sb.from("reglages").select("valeur").eq("cle", "whatsapp_alerte").maybeSingle();
  const destWa = String(reg?.valeur ?? "").replace(/\D/g, "");

  const { data, error } = await sb.from("reservations")
    .select("id, client, formule, lit_id, debut, fin, nom, telephone, email, universite, message, montant, statut, created_at, notifie_le, notifie_wa_le, jeton_decision")
    .eq("source", "site").or("notifie_le.is.null,notifie_wa_le.is.null").gte("created_at", new Date(Date.now() - 2 * 864e5).toISOString()).order("id").limit(20);
  if (error) return new Response(JSON.stringify({ erreur: error.message }), { status: 500 });

  let envoyes = 0, whatsapp = 0;
  for (const r of data ?? []) {
    // 1) WhatsApp : on « réserve » l'envoi d'abord, pour ne jamais alerter deux fois ; on libère si l'envoi échoue.
    if (!r.notifie_wa_le && r.statut === "en_attente" && cleWa && destWa) {
      const { data: pris } = await sb.from("reservations").update({ notifie_wa_le: new Date().toISOString() })
        .eq("id", r.id).is("notifie_wa_le", null).select("id");
      if (pris?.length) {
        const ok = await alerterWhatsApp(cleWa, destWa, r).catch((e) => { console.error("Kapso", e); return false; });
        if (ok) whatsapp++;
        else await sb.from("reservations").update({ notifie_wa_le: null }).eq("id", r.id);
      }
    }
    // 2) E-mail
    if (r.notifie_le || !cle || !dest) continue;
    let lit = "N'importe quel lit libre";
    if (r.lit_id) { const { data: l } = await sb.rpc("libelle_lit", { p_lit: r.lit_id }); if (l) lit = l; }
    const ref = "DL-" + String(r.id).padStart(4, "0");
    let tel = String(r.telephone).replace(/\D/g, "");
    if (tel.startsWith("00")) tel = tel.slice(2);
    if (tel.startsWith("0")) tel = "243" + tel.slice(1);
    if (tel.length === 9) tel = "243" + tel;
    const lignes: [string, unknown][] = [
      ["Client", r.client === "etudiant" ? "Étudiant" : "Voyageur"], ["Formule", r.formule], ["Lit", lit],
      ["Du", r.debut], ["Au (départ)", r.fin], ["Montant estimé", r.montant != null ? r.montant + " $" : "—"],
      ["Nom", r.nom], ["Téléphone", r.telephone], ["E-mail", r.email], ["Université", r.universite], ["Message", r.message],
    ];
    const html = `<h2>Nouvelle demande ${ref}</h2><table cellpadding="6" style="border-collapse:collapse">${
      lignes.filter(([, v]) => v).map(([k, v]) => `<tr><td style="color:#59636F">${k}</td><td><b>${echap(v)}</b></td></tr>`).join("")
    }</table><p><a href="https://wa.me/${tel}">Ouvrir WhatsApp avec ${echap(r.nom)}</a>${
      Deno.env.get("ADMIN_URL") ? ` · <a href="${echap(Deno.env.get("ADMIN_URL"))}">Ouvrir l'admin</a>` : ""}</p>`;

    const rep = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${cle}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "The Dorms <onboarding@resend.dev>", to: [dest], subject: `Nouvelle demande ${ref} — ${r.nom}`, html }),
    });
    if (rep.ok) {
      await sb.from("reservations").update({ notifie_le: new Date().toISOString() }).eq("id", r.id);
      envoyes++;
    } else {
      console.error("Resend", rep.status, await rep.text());
    }
  }
  return new Response(JSON.stringify({ envoyes, whatsapp }), { headers: { "Content-Type": "application/json" } });
});
