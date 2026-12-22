import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { BlockList, isIP } from "node:net";

// Le hub ne répond qu'au réseau interne : le back des apps, un VPN, la machine elle-même. Ce contrôle n'a pas
// de réglage. Un hub publié par erreur (Ingress, tunnel, port ouvert) refuse les visiteurs au lieu de les servir.
//
// Deux signes d'une requête venue d'Internet :
//   - la connexion vient d'une adresse publique ;
//   - elle vient d'un proxy interne, qui a noté l'adresse publique de son visiteur dans un en-tête. Le visiteur
//     peut ajouter des en-têtes, jamais retirer celui que le proxy écrit.
// Reste invisible un équilibreur TCP qui masque l'adresse du visiteur sans l'écrire nulle part : là, seul le
// réseau protège (pas de Service public, NetworkPolicy), voir le README.

const INTERNAL = new BlockList();
INTERNAL.addSubnet("127.0.0.0", 8);
INTERNAL.addSubnet("10.0.0.0", 8);
INTERNAL.addSubnet("172.16.0.0", 12);
INTERNAL.addSubnet("192.168.0.0", 16);
INTERNAL.addSubnet("100.64.0.0", 10); // VPN maillés, réseaux de cluster
INTERNAL.addSubnet("169.254.0.0", 16);
INTERNAL.addAddress("::1", "ipv6");
INTERNAL.addSubnet("fc00::", 7, "ipv6");
INTERNAL.addSubnet("fe80::", 10, "ipv6");

/** Adresse seule, sans guillemets, crochets, port, zone, ni préfixe IPv4 dans IPv6. */
function bareAddress(value: string): string {
  let ip = value.trim().replace(/^"|"$/g, "").toLowerCase();
  if (ip.startsWith("[")) ip = ip.slice(1).split("]")[0]!;
  else if (ip.split(":").length === 2) ip = ip.split(":")[0]!;
  ip = ip.split("%")[0]!;
  return ip.startsWith("::ffff:") && ip.includes(".") ? ip.slice(7) : ip;
}

/** Adresse privée, locale ou de VPN. Une valeur illisible ne l'est pas : dans le doute, le hub refuse. */
export function isInternalAddress(value: string): boolean {
  const ip = bareAddress(value);
  const version = isIP(ip);
  return version !== 0 && INTERNAL.check(ip, version === 6 ? "ipv6" : "ipv4");
}

/** En-têtes où un proxy, un CDN ou un tunnel écrit l'adresse de son visiteur. */
const VISITOR_HEADERS = [
  "x-forwarded-for",
  "x-original-forwarded-for",
  "x-real-ip",
  "x-client-ip",
  "true-client-ip",
  "cf-connecting-ip",
  "cf-connecting-ipv6",
  "fly-client-ip",
  "x-envoy-external-address",
];

/** Pourquoi la requête vient d'Internet, ou null si elle vient du réseau interne. */
export function publicOrigin(peer: string | undefined, headers: IncomingHttpHeaders): string | null {
  if (!peer || !isInternalAddress(peer)) return "connexion depuis une adresse publique";
  for (const name of VISITOR_HEADERS) {
    const visitors = String(headers[name] ?? "").split(",").filter((part) => part.trim());
    if (!visitors.every(isInternalAddress)) return `visiteur public dans l'en-tête ${name}`;
  }
  // Forwarded: for=192.0.2.1;proto=https, for="[2001:db8::1]:4711"
  for (const part of String(headers.forwarded ?? "").split(/[,;]/)) {
    const [key = "", value = ""] = part.split("=");
    if (key.trim().toLowerCase() === "for" && !isInternalAddress(value)) return "visiteur public dans l'en-tête forwarded";
  }
  return null;
}

type Listener = (req: IncomingMessage, res: ServerResponse) => unknown;

/** Place le contrôle devant toutes les routes du hub, avant de lire quoi que ce soit de la requête. */
export function internalOnly(listener: Listener, warn: (message: string) => void = console.warn): Listener {
  const warned = new Set<string>();
  return (req, res) => {
    const reason = publicOrigin(req.socket.remoteAddress, req.headers);
    if (!reason) return listener(req, res);
    if (!warned.has(reason)) {
      warned.add(reason); // une fois par motif : un robot ne remplit pas les journaux
      warn(
        `[snapticket-hub] requête refusée : ${reason}. Le hub ne répond qu'au réseau interne : retirez son accès public, ` +
          "et faites passer les retours par le back de l'app (README, « Relier l'app au hub »)",
      );
    }
    // Le corps n'est pas lu : la connexion se ferme avec la réponse.
    res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close" });
    res.end(JSON.stringify({ error: "This hub only answers its internal network" }));
  };
}
