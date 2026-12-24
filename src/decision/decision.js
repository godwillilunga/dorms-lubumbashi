/* Page ouverte depuis l'e-mail d'alerte du gérant : approuver ou refuser UNE demande (jeton secret dans ?d=…). */
(function () {
  "use strict";
  var vue = document.getElementById("vue"), jeton = new URLSearchParams(location.search).get("d") || "", R = null;
  var STATUTS = { en_attente: "En attente", approuvee: "Approuvée", confirmee: "Confirmée", refusee: "Refusée", annulee: "Annulée", terminee: "Terminée", conflit: "Conflit Airbnb" };
  var ERREURS = {
    INTROUVABLE: "Ce lien n'est pas valable ou a expiré. Ouvrez l'espace admin.",
    DEJA_TRAITEE: "Cette demande a déjà été traitée.",
    LIT_PRIS: "Ce lit vient d'être pris sur ces dates. Choisissez-en un autre.",
    MONTANT: "Indiquez un montant valable."
  };
  var e = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var fdate = function (s) { return s.slice(0, 10).split("-").reverse().join("/"); };

  var appeler = function (corps) {
    corps.jeton = jeton;
    return fetch(window.DORMS_DECISION.url + "/functions/v1/decision", { method: "POST", headers: { "Content-Type": "application/json", apikey: window.DORMS_DECISION.key, Authorization: "Bearer " + window.DORMS_DECISION.key }, body: JSON.stringify(corps) })
      .then(function (rep) { return rep.json().then(function (d) { if (!rep.ok) throw new Error(d.erreur || "SERVEUR"); return d; }); });
  };
  var texteErreur = function (err) { return ERREURS[err.message] || "La connexion a échoué. Réessayez dans un instant."; };

  var details = function () {
    var l = [["Client", R.client === "etudiant" ? "Étudiant" : "Voyageur"], ["Arrivée", fdate(R.debut)], ["Départ", fdate(R.fin)],
      ["Lit", R.lit || "Pas de préférence"], ["Montant", R.montant == null ? "" : +R.montant + " $"], ["Téléphone", R.telephone],
      ["E-mail", R.email], ["Université", R.universite], ["Message", R.message]];
    return '<article class="fiche"><header><b>' + e(R.nom) + '</b><span class="statut ' + e(R.statut) + '">' + e(STATUTS[R.statut] || R.statut) + "</span></header><dl>" +
      l.filter(function (x) { return x[1]; }).map(function (x) { return "<dt>" + x[0] + "</dt><dd>" + e(x[1]) + "</dd>"; }).join("") + "</dl></article>";
  };

  var afficher = function (note) {
    var h = "<h1>Demande " + e(R.ref) + "</h1>" + details();
    if (R.statut === "en_attente") {
      if (R.lits.length) {
        h += '<form class="carte-blanche" id="ok"><div class="champ"><label for="lit">Lit attribué</label><select id="lit">' +
          R.lits.map(function (l) { return '<option value="' + l.id + '"' + (l.id === R.lit_id ? " selected" : "") + ">" + e(l.libelle) + "</option>"; }).join("") +
          '</select></div><div class="champ"><label for="montant">Montant total ($)</label><input id="montant" type="number" min="0" step="0.01" inputmode="decimal" required value="' + e(R.montant == null ? "" : +R.montant) + '"></div>' +
          '<button class="btn btn-or" type="submit">Approuver</button></form>';
      } else h += '<p class="info">Aucun lit de ce type n\'est libre sur toute la période.</p>';
      h += '<button class="btn btn-ligne" type="button" id="non">Refuser</button><p class="petit">Le client n\'est pas prévenu automatiquement : après votre choix, le message à lui envoyer est préparé.</p>';
    } else {
      if (R.statut === "approuvee" || R.statut === "refusee")
        h += "<p>" + (R.statut === "approuvee" ? "Le lit est bloqué sur ces dates. Envoyez maintenant les instructions de paiement au client." : "La demande est refusée. Vous pouvez prévenir le client.") + "</p>";
      if (R.reponse)
        h += '<div class="champ"><label for="rep">Message pour le client (' + e(R.telephone) + ')</label><textarea id="rep" rows="9" readonly>' + e(R.reponse) + '</textarea></div>' +
          '<button class="btn btn-or" type="button" id="copier">Copier le message</button><p class="petit">Le client voit le numéro depuis lequel vous écrivez : envoyez ce message depuis le téléphone du gérant.</p>';
    }
    h += '<p class="alerte" role="alert" id="err"' + (note ? "" : " hidden") + ">" + e(note || "") + '</p><p class="petit"><a href="../admin/">Ouvrir l\'espace admin</a></p>';
    vue.innerHTML = h;

    var decider = function (corps) {
      Array.prototype.forEach.call(vue.querySelectorAll("button"), function (b) { b.disabled = true; });
      appeler(corps).then(function (d) { R = d; afficher(); window.scrollTo(0, 0); }).catch(function (err) {
        // On relit la demande : elle a pu être traitée ailleurs, ou le lit pris entre-temps.
        appeler({ action: "voir" }).then(function (d) { R = d; afficher(texteErreur(err)); }).catch(function () { afficher(texteErreur(err)); });
      });
    };
    var copier = document.getElementById("copier");
    if (copier) copier.onclick = function () {
      var z = document.getElementById("rep"), fait = function () { copier.textContent = "Message copié"; };
      var manuel = function () { z.focus(); z.select(); if (document.execCommand("copy")) fait(); };
      if (navigator.clipboard) navigator.clipboard.writeText(z.value).then(fait, manuel); else manuel();
    };
    var ok = document.getElementById("ok"), non = document.getElementById("non");
    if (ok) ok.onsubmit = function (ev) {
      ev.preventDefault();
      decider({ action: "approuver", lit: +document.getElementById("lit").value, montant: document.getElementById("montant").value });
    };
    if (non) non.onclick = function () {
      if (!non.dataset.sur) { non.dataset.sur = "1"; non.textContent = "Appuyez encore pour confirmer le refus"; return; }
      decider({ action: "refuser" });
    };
  };

  appeler({ action: "voir" }).then(function (d) { R = d; afficher(); }).catch(function (err) {
    vue.innerHTML = "<h1>Demande de réservation</h1><p class='alerte'>" + e(texteErreur(err)) + "</p><p><a href='../admin/'>Ouvrir l'espace admin</a></p>";
  });
})();
