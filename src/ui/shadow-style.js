// Styles d'un Shadow DOM injecté dans Vinted. Une balise <style> en ligne peut être refusée par la politique
// de sécurité (CSP) de la page ; une feuille construite en JavaScript (adoptedStyleSheets) n'est pas concernée.
export function applyShadowStyle(root, css) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement("style");
    style.textContent = css;
    root.prepend(style);
  }
}
