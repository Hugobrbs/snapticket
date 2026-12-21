/**
 * Variables d'environnement dans le fichier de configuration : "${NOM}", ou "${NOM:-défaut}" quand la variable
 * est absente ou vide. Seules les chaînes sont lues (jamais les clés) ; "$${" s'écrit pour un « ${ » littéral.
 * Le fichier reste le même d'un environnement à l'autre (ConfigMap, image), seules les variables changent.
 */
const PATTERN = /\$\$\{|\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

export function interpolateEnv(value: unknown, env: NodeJS.ProcessEnv): unknown {
  const missing: string[] = [];
  const walk = (node: unknown, path: string): unknown => {
    if (typeof node === "string") {
      return node.replace(PATTERN, (match, name: string | undefined, fallback: string | undefined) => {
        if (!name) return "${"; // $${ : littéral
        const found = env[name];
        if (found !== undefined && found !== "") return found;
        if (fallback !== undefined) return fallback;
        missing.push(`${name} (${path || "racine"})`);
        return match;
      });
    }
    if (Array.isArray(node)) return node.map((item, i) => walk(item, `${path}[${i}]`));
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item, path ? `${path}.${key}` : key)]));
    }
    return node;
  };
  const result = walk(value, "");
  if (missing.length) throw new Error(`Variable d'environnement absente ou vide : ${missing.join(", ")}`);
  return result;
}
