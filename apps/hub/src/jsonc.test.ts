import { describe, expect, it } from "vitest";
import { parseJsonc } from "./jsonc";

describe("parseJsonc", () => {
  it("accepte commentaires et virgules finales, sans toucher aux chaînes", () => {
    const text = `{
      // Langue des tickets
      "locale": "fr", /* en ligne */
      "apiUrl": "https://api.example.com//v1", // une URL garde ses //
      "text": "pas /* un commentaire */ ici, ni // là",
      "quote": "un \\" puis // encore",
      "virgule": "a,}",
      "list": [1, 2, 3,],
      /*
        bloc
      */
      "nested": { "a": true, },
    }`;
    expect(parseJsonc(text)).toEqual({
      locale: "fr",
      apiUrl: "https://api.example.com//v1",
      text: "pas /* un commentaire */ ici, ni // là",
      quote: 'un " puis // encore',
      virgule: "a,}",
      list: [1, 2, 3],
      nested: { a: true },
    });
  });

  it("une virgule suivie d'un commentaire puis de } reste une virgule finale", () => {
    expect(parseJsonc('{ "a": 1, // fin\n }')).toEqual({ a: 1 });
  });

  it("le JSON strict passe tel quel ; une vraie erreur garde sa position dans le fichier", () => {
    expect(parseJsonc('{"a":[1,{"b":null}]}')).toEqual({ a: [1, { b: null }] });
    const broken = '{\n  // commentaire\n  "a": 1\n  "b": 2\n}';
    let message = "";
    try {
      parseJsonc(broken);
    } catch (error) {
      message = (error as Error).message;
    }
    // Même erreur, à la même position, que sur le texte sans le commentaire.
    let reference = "";
    try {
      JSON.parse(broken.replace("// commentaire", "              "));
    } catch (error) {
      reference = (error as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).toBe(reference);
  });

  it("deux virgules de suite restent une erreur", () => {
    expect(() => parseJsonc('{ "a": 1,, }')).toThrow(SyntaxError);
  });
});
