const MAX_LIMITER_KEYS = 50_000;

/** Fenêtre fixe par clé, mémoire bornée : purge des fenêtres expirées au plus une fois par fenêtre, puis éviction. */
export function createRateLimiter({ max, windowMs }: { max: number; windowMs: number }) {
  const windows = new Map<string, { count: number; resetAt: number }>();
  let nextPrune = 0;
  return {
    /** Sans rien compter. */
    peek(key: string): { max: number; remaining: number; windowMs: number; resetInMs: number } {
      const now = Date.now();
      const entry = windows.get(key);
      const open = entry !== undefined && entry.resetAt > now;
      return { max, remaining: open ? Math.max(0, max - entry.count) : max, windowMs, resetInMs: open ? entry.resetAt - now : 0 };
    },
    take(key: string): boolean {
      const now = Date.now();
      let entry = windows.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        windows.delete(key);
        windows.set(key, entry);
      }
      entry.count++;
      if (windows.size > MAX_LIMITER_KEYS) {
        if (now >= nextPrune) {
          nextPrune = now + windowMs;
          for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
        }
        // Toujours trop : on évince les plus anciennes (ordre d'insertion de la Map).
        for (const k of windows.keys()) {
          if (windows.size <= MAX_LIMITER_KEYS) break;
          windows.delete(k);
        }
      }
      return entry.count <= max;
    },
    forget: (key: string) => void windows.delete(key),
    /** Rend un passage compté pour rien. */
    give(key: string): void {
      const entry = windows.get(key);
      if (entry && entry.count > 0) entry.count--;
    },
  };
}

// =============================================================================
// Garde-fous des discussions de recette
// =============================================================================
//
// Chaque question ou réponse appelle un agent, qui consomme du temps et des jetons : ces messages ont leurs
// propres limites, séparées des envois. Une validation n'appelle personne : elle n'y compte pas.

export interface DiscussionLimits {
  /** Messages par heure, par testeur et par projet. Défaut : 30. */
  perHour?: number;
  /** Messages par heure et par testeur sur un même ticket. Défaut : 10. */
  perTicket?: number;
  /** Messages d'affilée sur un ticket sans réponse de l'agent ni de l'équipe, tous testeurs confondus. Défaut : 3. */
  unanswered?: number;
}

/** Ce qu'un testeur peut encore écrire sur un ticket, et la limite la plus proche. */
export interface MessageQuota {
  remaining: number;
  resetInMs: number;
  reason: "hour" | "ticket" | "unanswered";
}

const HOUR = 3600_000;
/** Un message tout juste posté peut manquer à une lecture partie avant lui. */
const FRESH_MS = 30_000;
/** Un envoi réessayé (réponse perdue) garde son identifiant : il n'est compté qu'une fois, ce nombre de fois au plus. */
const FREE_RETRIES = 5;

interface Said {
  author: string;
  outcome?: string;
  createdAt: string;
}

export function createDiscussionGuard({ perHour = 30, perTicket = 10, unanswered = 3 }: DiscussionLimits = {}, sharedFactor = 10) {
  const hourly = createRateLimiter({ max: perHour, windowMs: HOUR });
  /** Commun aux projets de l'entrée « * » : changer de nom de projet ne remet pas le compte à zéro. */
  const shared = createRateLimiter({ max: perHour * sharedFactor, windowMs: HOUR });
  const retries = createRateLimiter({ max: 1 + FREE_RETRIES, windowMs: HOUR });
  const byTicket = createRateLimiter({ max: perTicket, windowMs: HOUR });
  /** Heures des messages sans réponse, par ticket. Oubliées après une heure : un agent muet ne bloque personne. */
  const waiting = new Map<string, number[]>();
  const recent = (ticket: string) => (waiting.get(ticket) ?? []).filter((at) => at > Date.now() - HOUR);
  const remember = (ticket: string, times: number[]) => {
    waiting.delete(ticket);
    if (times.length) waiting.set(ticket, times);
    for (const oldest of waiting.keys()) {
      if (waiting.size <= MAX_LIMITER_KEYS) break;
      waiting.delete(oldest);
    }
  };

  return (who: string, project: string, ticketId: string, viaJoker = false) => {
    const ticket = ticketId.toLowerCase();
    const keys = [`${who}:${project}`, `${who}:${ticket}`] as const;
    let attempt: string | undefined;
    let counted = false;
    const quota = (): MessageQuota => {
      const open = recent(ticket);
      const left = Math.max(0, unanswered - open.length);
      const all: MessageQuota[] = [
        { remaining: left, resetInMs: left ? 0 : open[open.length - unanswered]! + HOUR - Date.now(), reason: "unanswered" },
        { ...pick(byTicket.peek(keys[1])), reason: "ticket" },
        { ...pick(hourly.peek(keys[0])), reason: "hour" },
        ...(viaJoker ? [{ ...pick(shared.peek(who)), reason: "hour" as const }] : []),
      ];
      // La plus proche ; à égalité, celle qui dure le plus longtemps.
      return all.sort((a, b) => a.remaining - b.remaining || b.resetInMs - a.resetInMs)[0]!;
    };
    return {
      quota,
      /**
       * Compte un message. Faux : une limite est atteinte, rien n'est compté. Le même envoi réessayé (requestId)
       * passe sans être recompté : le fournisseur ne le poste qu'une fois.
       */
      take(requestId?: string): boolean {
        attempt = requestId && `${keys[1]}:${requestId}`;
        const again = attempt && retries.peek(attempt);
        if (again && again.remaining > 0 && again.remaining < again.max) {
          retries.take(attempt!);
          return true;
        }
        if (quota().remaining <= 0) return false;
        counted = true;
        if (attempt) retries.take(attempt);
        hourly.take(keys[0]);
        if (viaJoker) shared.take(who);
        byTicket.take(keys[1]);
        remember(ticket, [...recent(ticket), Date.now()]);
        return true;
      },
      /** Le message n'est finalement pas parti : il ne compte nulle part, et n'attend aucune réponse. */
      release() {
        if (!counted) return;
        counted = false;
        if (attempt) retries.forget(attempt);
        hourly.give(keys[0]);
        if (viaJoker) shared.give(who);
        byTicket.give(keys[1]);
        remember(ticket, recent(ticket).slice(0, -1));
      },
      /** Discussion relue dans l'outil : une réponse remet le compte des messages en attente à zéro. */
      seen(messages: readonly Said[]) {
        const times: number[] = [];
        for (const { author, outcome, createdAt } of [...messages].reverse()) {
          if (author !== "tester" || outcome === "validated" || outcome === "bug") break;
          if (!outcome) continue; // retour ajouté au ticket : ni question, ni réponse
          const at = Date.parse(createdAt);
          if (at > Date.now() - HOUR) times.unshift(at);
        }
        // Postés à l'instant, et absents de cette lecture : ils s'ajoutent à ceux qu'elle rend.
        const isFresh = (at: number) => at > Date.now() - FRESH_MS;
        const missing = recent(ticket).filter(isFresh).slice(times.filter(isFresh).length);
        remember(ticket, [...times, ...missing]);
      },
    };
  };
}

const pick = ({ remaining, resetInMs }: { remaining: number; resetInMs: number }) => ({ remaining, resetInMs });
