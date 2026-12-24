// Fonction Edge « decision » (déployée SANS vérification JWT) : sert la page /decision/ du site.
// Le gérant reçoit par WhatsApp un lien contenant le jeton secret d'UNE demande ; ce jeton permet seulement
// de voir cette demande, puis de l'approuver ou de la refuser une seule fois. Il expire après 30 jours.
//   POST { jeton, action: "voir" }                      -> détails + lits libres
//   POST { jeton, action: "approuver", lit, montant }   -> statut « approuvee »
//   POST { jeton, action: "refuser" }                   -> statut « refusee »
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const SITES = ["https://dormslubumbashi.com", "https://www.dormslubumbashi.com"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fdate = (d: string) => d.slice(0, 10).split("-").reverse().join("/");

function cors(req: Request): Record<string, string> {
  const o = req.headers.get("Origin") || "";
  if (!SITES.includes(o)) return {};
  return { "Access-Control-Allow-Origin": o, "Vary": "Origin", "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type" };
}

function numero(t: string) {
  let tel = String(t).replace(/\D/g, "");
  if (tel.startsWith("00")) tel = tel.slice(2);
  if (tel.startsWith("0")) tel = "243" + tel.slice(1);
  if (tel.length === 9) tel = "243" + tel;
  return tel;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  const h = { "Content-Type": "application/json", "Cache-Control": "no-store", ...cors(req) };
  const reponse = (corps: unknown, status = 200) => new Response(JSON.stringify(corps), { status, headers: h });
  if (req.method !== "POST") return reponse({ erreur: "METHODE" }, 405);

  let d: Record<string, unknown>;
  try { d = await req.json(); } catch { return reponse({ erreur: "JSON" }, 400); }
  const jeton = String(d?.jeton ?? ""), action = String(d?.action ?? "voir");
  if (!UUID.test(jeton)) return reponse({ erreur: "INTROUVABLE" }, 404);
  if (!["voir", "approuver", "refuser"].includes(action)) return reponse({ erreur: "ACTION" }, 400);

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const lire = () => sb.from("reservations")
    .select("id, client, formule, lit_id, debut, fin, nom, telephone, email, universite, message, langue, montant, statut, created_at")
    .eq("jeton_decision", jeton).eq("source", "site")
    .gte("created_at", new Date(Date.now() - 30 * 864e5).toISOString()).maybeSingle();

  let { data: r, error } = await lire();
  if (error) { console.error(error.message); return reponse({ erreur: "SERVEUR" }, 500); }
  if (!r) return reponse({ erreur: "INTROUVABLE" }, 404);

  const lits = async () => {
    const { data, error } = await sb.rpc("lits_libres", { p_debut: r!.debut, p_fin: r!.fin, p_formule: r!.formule });
    if (error) throw new Error(error.message);
    return (data ?? []) as { id: number; libelle: string }[];
  };

  try {
    if (action !== "voir") {
      if (r.statut !== "en_attente") return reponse({ erreur: "DEJA_TRAITEE", statut: r.statut }, 409);
      let champs: Record<string, unknown> = { statut: "refusee" };
      if (action === "approuver") {
        const lit = Number(d.lit), montant = Number(d.montant);
        if (d.montant === "" || d.montant == null || !Number.isFinite(montant) || montant < 0 || montant > 100000) return reponse({ erreur: "MONTANT" }, 400);
        if (!(await lits()).some((l) => l.id === lit)) return reponse({ erreur: "LIT_PRIS" }, 409);
        champs = { statut: "approuvee", lit_id: lit, montant };
      }
      // « en_attente » dans le filtre : deux appuis ou deux appareils ne peuvent pas décider deux fois.
      const { data: maj, error: e2 } = await sb.from("reservations").update(champs)
        .eq("id", r.id).eq("statut", "en_attente").select("id");
      if (e2) return reponse({ erreur: e2.code === "23P01" ? "LIT_PRIS" : "SERVEUR" }, e2.code === "23P01" ? 409 : 500);
      if (!maj?.length) return reponse({ erreur: "DEJA_TRAITEE" }, 409);
      ({ data: r, error } = await lire());
      if (error || !r) return reponse({ erreur: "SERVEUR" }, 500);
    }

    const ref = "DL-" + String(r.id).padStart(4, "0"), en = r.langue === "en";
    let lit = "";
    if (r.lit_id) { const { data: l } = await sb.rpc("libelle_lit", { p_lit: r.lit_id }); lit = l ?? ""; }

    let message = "";
    if (r.statut === "approuvee") {
      const { data: regs } = await sb.from("reglages").select("cle, valeur").in("cle", ["instructions_paiement", "instructions_paiement_en"]);
      const reg = Object.fromEntries((regs ?? []).map((x) => [x.cle, x.valeur]));
      const instr = (en ? reg.instructions_paiement_en : "") || reg.instructions_paiement || "";
      message = en
        ? `Hello ${r.nom}, your booking request ${ref} at The Dorms Lubumbashi is accepted: ${lit}, ${fdate(r.debut)} to ${fdate(r.fin)}, total ${Number(r.montant)} $.\n\n${instr}\n\nYour place is confirmed as soon as we receive the payment. Thank you!`
        : `Bonjour ${r.nom}, votre demande ${ref} aux Dorms Lubumbashi est acceptée : ${lit}, du ${fdate(r.debut)} au ${fdate(r.fin)}, total ${Number(r.montant)} $.\n\n${instr}\n\nVotre place est confirmée dès réception du paiement. Merci !`;
    } else if (r.statut === "refusee") {
      message = en
        ? `Hello ${r.nom}, thank you for your request ${ref}. Unfortunately we cannot accept it for these dates. Feel free to ask us for other dates.`
        : `Bonjour ${r.nom}, merci pour votre demande ${ref}. Malheureusement, nous ne pouvons pas l'accepter pour ces dates. N'hésitez pas à nous demander d'autres dates.`;
    }
    return reponse({
      ref, statut: r.statut, client: r.client, formule: r.formule, debut: r.debut, fin: r.fin, nom: r.nom, telephone: r.telephone,
      email: r.email, universite: r.universite, message: r.message, montant: r.montant, lit_id: r.lit_id, lit,
      lits: r.statut === "en_attente" ? await lits() : [],
      wa: "https://wa.me/" + numero(r.telephone) + (message ? "?text=" + encodeURIComponent(message) : ""),
    });
  } catch (e) {
    console.error(e);
    return reponse({ erreur: "SERVEUR" }, 500);
  }
});
