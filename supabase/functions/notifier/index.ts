// Fonction Edge « notifier » : envoie un e-mail au propriétaire pour chaque nouvelle demande pas encore signalée.
// Secrets à définir dans Supabase > Edge Functions > Secrets :
//   RESEND_API_KEY  (clé gratuite sur resend.com)
//   NOTIF_EMAIL     (adresse e-mail qui reçoit les alertes)
//   ADMIN_URL       (facultatif) lien vers votre page admin, ex. https://…/admin/
// Elle peut être appelée par n'importe qui sans danger : elle n'envoie que les demandes pas encore signalées, et seulement à vous.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const echap = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

Deno.serve(async () => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const cle = Deno.env.get("RESEND_API_KEY"), dest = Deno.env.get("NOTIF_EMAIL");
  if (!cle || !dest) return new Response(JSON.stringify({ erreur: "RESEND_API_KEY ou NOTIF_EMAIL manquant" }), { status: 500 });

  const { data, error } = await sb.from("reservations")
    .select("id, client, formule, lit_id, debut, fin, nom, telephone, email, universite, message, montant, created_at, jeton_decision")
    .eq("source", "site").is("notifie_le", null).order("id").limit(20);
  if (error) return new Response(JSON.stringify({ erreur: error.message }), { status: 500 });

  let envoyes = 0;
  for (const r of data ?? []) {
    // On « réserve » l'envoi d'abord : si la fonction est appelée deux fois en même temps, un seul e-mail part.
    const { data: pris } = await sb.from("reservations").update({ notifie_le: new Date().toISOString() })
      .eq("id", r.id).is("notifie_le", null).select("id");
    if (!pris?.length) continue;
    let lit = "N'importe quel lit libre";
    if (r.lit_id) { const { data: l } = await sb.rpc("libelle_lit", { p_lit: r.lit_id }); if (l) lit = l; }
    const ref = "DL-" + String(r.id).padStart(4, "0");
    const lignes: [string, unknown][] = [
      ["Client", r.client === "etudiant" ? "Étudiant" : "Voyageur"], ["Formule", r.formule], ["Lit", lit],
      ["Du", r.debut], ["Au (départ)", r.fin], ["Montant estimé", r.montant != null ? r.montant + " $" : "—"],
      ["Nom", r.nom], ["Téléphone", r.telephone], ["E-mail", r.email], ["Université", r.universite], ["Message", r.message],
    ];
    const html = `<h2>Nouvelle demande ${ref}</h2><table cellpadding="6" style="border-collapse:collapse">${
      lignes.filter(([, v]) => v).map(([k, v]) => `<tr><td style="color:#59636F">${k}</td><td><b>${echap(v)}</b></td></tr>`).join("")
    }</table><p style="margin:24px 0"><a href="https://dormslubumbashi.com/decision/?d=${r.jeton_decision}" style="background:#E9B526;color:#1F2630;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:bold">Approuver ou refuser</a></p><p style="color:#59636F">Ce lien permet de décider sans connexion : ne transférez pas cet e-mail.${
      Deno.env.get("ADMIN_URL") ? ` · <a href="${echap(Deno.env.get("ADMIN_URL"))}">Ouvrir l'admin</a>` : ""}</p>`;

    const rep: Response | null = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${cle}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "The Dorms <notifications@dormslubumbashi.com>", to: [dest], subject: `Nouvelle demande ${ref} — ${r.nom}`, html }),
    }).catch((e) => { console.error("Resend", e); return null; });
    if (rep?.ok) envoyes++;
    else {
      if (rep) console.error("Resend", rep.status, await rep.text());
      await sb.from("reservations").update({ notifie_le: null }).eq("id", r.id);   // échec : on réessaiera à la prochaine demande
    }
  }
  return new Response(JSON.stringify({ envoyes }), { headers: { "Content-Type": "application/json" } });
});
