import { beforeEach, describe, expect, it } from "vitest";
import { cssSelector, describeElement, fieldLabel, shortLabel } from "./element";
import { buildMask } from "./mask";

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("cssSelector", () => {
  it("utilise un id unique et stable", () => {
    document.body.innerHTML = `<div><button id="save">OK</button></div>`;
    expect(cssSelector(document.querySelector("button")!)).toBe("#save");
  });

  it("préfère un attribut de test unique", () => {
    document.body.innerHTML = `<ul><li data-testid="row-a">A</li><li data-testid="row-b">B</li></ul>`;
    expect(cssSelector(document.querySelectorAll("li")[1]!)).toBe('[data-testid="row-b"]');
  });

  it("ignore les id et classes générés et remonte jusqu'à l'unicité", () => {
    document.body.innerHTML = `
      <section class="card css-1x2y3z"><p>a</p><p class="note">b</p></section>
      <section class="card"><p>c</p><p class="note">d</p></section>`;
    const target = document.querySelectorAll("p.note")[1]!;
    const selector = cssSelector(target);
    expect(selector).not.toContain("css-1x2y3z");
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    expect(document.querySelector(selector)).toBe(target);
  });

  it("ignore les id de useId (:r1:)", () => {
    document.body.innerHTML = `<div><input id=":r1:" /></div><div><input /></div>`;
    const selector = cssSelector(document.querySelectorAll("input")[0]!);
    expect(selector).not.toContain(":r1:");
    expect(document.querySelector(selector)).toBe(document.querySelectorAll("input")[0]);
  });
});

describe("describeElement", () => {
  it("remonte jusqu'au data-snap-src le plus proche et tronque le texte", () => {
    document.body.innerHTML = `<div data-snap-src="src/Header.tsx:12"><span role="button" aria-label="Menu">${"x".repeat(300)}</span></div>`;
    const info = describeElement(document.querySelector("span")!);
    expect(info.source).toBe("src/Header.tsx:12");
    expect(info.tag).toBe("span");
    expect(info.role).toBe("button");
    expect(info.ariaLabel).toBe("Menu");
    expect(info.text!.length).toBeLessThanOrEqual(160);
  });

  it("n'envoie jamais le texte d'une zone masquée", () => {
    const mask = buildMask([".iban"]);
    document.body.innerHTML = `
      <section id="card">Titulaire <span data-snap-mask>Jean Secret</span> IBAN <b class="iban">FR76 0000</b> fin</section>
      <div data-snap-mask aria-label="Solde 1 234 €"><p id="inner">Solde 1 234 €</p></div>
      <textarea id="note">valeur saisie</textarea>`;
    const card = describeElement(document.querySelector("#card")!, mask);
    expect(card.text).toBe("Titulaire IBAN fin");
    const inner = describeElement(document.querySelector("#inner")!, mask);
    expect(inner.text).toBeUndefined();
    const masked = describeElement(document.querySelector("[aria-label]")!, mask);
    expect(masked.ariaLabel).toBeUndefined();
    // Un champ n'envoie jamais sa valeur.
    expect(describeElement(document.querySelector("#note")!, mask).text).toBeUndefined();
  });

  it("sépare le texte de blocs distincts, pas celui d'une balise en ligne", () => {
    document.body.innerHTML = `
      <div id="kpi"><p>CA réalisé</p><div><span>322 416 €</span><div class="badge">+141,8 %</div></div><p>vs l'an <b>der</b>nier</p></div>`;
    expect(describeElement(document.querySelector("#kpi")!).text).toBe("CA réalisé 322 416 € +141,8 % vs l'an dernier");
  });

  it("borne les champs aux limites du serveur", () => {
    document.body.innerHTML = `<div data-testid="${"t".repeat(300)}" role="${"r".repeat(150)}" aria-label="${"a".repeat(400)}"></div>`;
    const info = describeElement(document.querySelector("div")!);
    expect(info.testId).toHaveLength(200);
    expect(info.role).toHaveLength(100);
    expect(info.ariaLabel).toHaveLength(300);
  });
});

describe("libellés des étapes", () => {
  it("shortLabel : texte, aria-label ou valeur d'un bouton, sinon id ou attribut de test", () => {
    document.body.innerHTML = `
      <button aria-label="Fermer"><svg></svg></button>
      <input type="submit" value="Valider" />
      <div id="panneau"></div>
      <div data-testid="carte"></div>
      <span class="css-1x2y3z"></span>`;
    const [close, submit, panel, card, span] = Array.from(document.querySelectorAll("button, input, div, span"));
    expect(shortLabel(close!)).toBe("button « Fermer »");
    expect(shortLabel(submit!)).toBe("submit « Valider »");
    expect(shortLabel(panel!)).toBe("div#panneau");
    expect(shortLabel(card!)).toBe("div[carte]");
    expect(shortLabel(span!)).toBe("span");
  });

  it("fieldLabel : label, aria-labelledby, placeholder ou name ; jamais la valeur ni une zone masquée", () => {
    document.body.innerHTML = `
      <span id="lbl">Montant HT</span><input id="a" aria-labelledby="lbl" value="1234" />
      <input id="b" placeholder="Rechercher" value="secret" />
      <input id="c" name="code_postal" />
      <label class="iban">IBAN <input id="d" /></label>`;
    const mask = buildMask([".iban"]);
    expect(fieldLabel(document.querySelector("#a")!, mask)).toBe("input « Montant HT »");
    expect(fieldLabel(document.querySelector("#b")!, mask)).toBe("input « Rechercher »");
    expect(fieldLabel(document.querySelector("#c")!, mask)).toBe("input « code_postal »");
    expect(fieldLabel(document.querySelector("#d")!, mask)).toBe("input");
  });

  it("fieldLabel d'un champ masqué : son libellé extérieur, jamais ses propres attributs", () => {
    document.body.innerHTML = `
      <label>Mot de passe <input id="p" type="password" placeholder="ex. Hugo2026!" /></label>
      <input id="s" type="password" aria-label="Code 4521" name="pin" />
      <label>Titulaire <span data-snap-mask>Jean Secret</span> <input id="t" data-snap-mask /></label>`;
    const mask = buildMask();
    expect(fieldLabel(document.querySelector("#p")!, mask)).toBe("input « Mot de passe »");
    expect(fieldLabel(document.querySelector("#s")!, mask)).toBe("input");
    expect(fieldLabel(document.querySelector("#t")!, mask)).toBe("input « Titulaire »");
  });
});
