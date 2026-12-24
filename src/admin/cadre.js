/* Anti-« clickjacking » : GitHub Pages ne permet pas l'en-tête X-Frame-Options, donc la page refuse
   elle-même de fonctionner si un autre site l'affiche dans un cadre. */
if (window.top !== window.self) { document.documentElement.textContent = ""; throw new Error("Affichage dans un cadre refusé"); }
