import type { Locale, Severity, TicketStatus, StepEntry } from "./types";

export type AnnotationTool = "arrow" | "rect" | "text" | "blur";
export type AnnotationColor = "red" | "yellow" | "blue" | "black";

/** Durée courte : « 40 min », « 1 h », « 1 h 20 ». */
export const span = (minutes: number) => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60}` : ""}`);

export interface Messages {
  launcher: string;
  hint: string;
  wholePage: string;
  /** Capture différée : bouton de la barre de sélection, son infobulle, le décompte et la légende de l'aperçu. */
  delayed: (seconds: number) => string;
  delayedHint: string;
  countdown: (seconds: number) => string;
  delayedLabel: string;
  cancel: string;
  capturing: string;
  dialogTitle: string;
  dialogSubtitle: (page: string) => string;
  close: string;
  type: string;
  types: Record<string, string>;
  title: string;
  titlePlaceholder: string;
  /** Retour dicté : le titre devient facultatif. */
  titleOptional: string;
  description: string;
  descriptionPlaceholder: string;
  /** Aide à la rédaction selon le type de retour. Un type propre à l'app garde descriptionPlaceholder. */
  descriptionPlaceholders: Record<string, string>;
  severity: string;
  severities: Record<Severity, string>;
  screenshot: string;
  noScreenshot: string;
  removeScreenshot: string;
  removeScreenshotHint: string;
  restoreScreenshot: string;
  imageRemoved: string;
  // Captures multiples
  captures: string;
  captureN: (n: number, total: number) => string;
  addCapture: string;
  capturesCount: (count: number, max: number) => string;
  capturesFull: (max: number) => string;
  noCaptures: string;
  deleteCapture: string;
  captionPlaceholder: string;
  captionLabel: (n: number) => string;
  minimize: string;
  move: string;
  moveHint: string;
  resizeHint: string;
  minimizeHint: string;
  resume: string;
  resumeLabel: (captures: number) => string;
  // Dictée
  dictate: string;
  dictateHint: string;
  dictationField: string;
  dictationMeta: (engine: "local" | "cloud" | "hub", duration: string) => string;
  dictationLoadError: string;
  areaLabel: (w: number, h: number) => string;
  elementLabel: string;
  pageLabel: string;
  technical: string;
  /** Ce qui sera joint, compté ; "" s'il n'y a rien. */
  technicalShow: string;
  technicalHide: string;
  technicalDetails: string;
  logs: Record<"steps" | "console" | "network" | "error" | "warn" | "unreachable", string>;
  stepTypes: Record<StepEntry["type"], string>;
  technicalCount: (steps: number, console: number, network: number) => string;
  attach: (items: string) => string;
  reporterName: string;
  reporterEmail: string;
  send: string;
  sending: string;
  creating: string;
  sent: (key?: string) => string;
  viewTicket: string;
  error: string;
  titleRequired: string;
  /** Noms des touches enregistrées dans les étapes. */
  keys: { Enter: string; Escape: string };
  // Annotations
  annotate: string;
  annotateTitle: string;
  annotateCanvas: string;
  tools: Record<AnnotationTool, string>;
  colors: Record<AnnotationColor, string>;
  color: string;
  undo: string;
  deleteShape: string;
  textSmaller: string;
  textLarger: string;
  annotateHint: string;
  done: string;
  textPlaceholder: string;
  annotateError: string;
  // File hors ligne
  queued: string;
  queuedFailed: string;
  // Doublons
  existing: string;
  findLabel: string;
  findPlaceholder: string;
  findHint: string;
  findNone: string;
  findFound: (count: number) => string;
  findError: string;
  findClose: string;
  chosen: string;
  unchoose: string;
  addTo: (key?: string) => string;
  targetGone: string;
  limit: {
    left: (count: number) => string;
    hint: (max: number, windowMinutes: number, resetMinutes: number) => string;
    full: (minutes: number) => string;
    queued: (minutes: number) => string;
    refused: (minutes: number) => string;
  };
  commented: (key?: string) => string;
  login: {
    title: string;
    text: string;
    button: string;
    waiting: string;
    reopen: string;
    denied: string;
    forbidden: string;
    blocked: string;
    failed: string;
    expired: string;
    as: (name: string) => string;
    logout: string;
  };
  // Mes retours
  mine: string;
  mineSubtitle: string;
  mineEmpty: string;
  mineError: string;
  mineUnavailable: string;
  retry: string;
  loading: string;
  newFeedback: string;
  statuses: Record<TicketStatus, string>;
  validate: string;
  stillBroken: string;
  reopenLabel: string;
  reopenPlaceholder: string;
  validated: string;
  reopened: string;
  actionError: string;
  toValidate: (count: number) => string;
  toValidateHint: (count: number) => string;
  // Cahier de recette
  review: {
    title: string;
    hint: string;
    toTest: (count: number) => string;
    back: string;
    fold: string;
    unfold: string;
    filter: string;
    filters: Record<"all" | "test" | "question" | "bug" | "validated", string>;
    states: Record<"pending" | "question" | "answered" | "bug" | "retest" | "validated", string>;
    started: (done: number, total: number) => string;
    startedHint: string;
    outcomes: Record<"validated" | "bug", string>;
    progress: (done: number, total: number) => string;
    empty: string;
    emptyFilter: string;
    groups: Record<"answered" | "started" | "retest" | "pending" | "question" | "bug" | "validated", string>;
    page: (from: number, to: number, total: number) => string;
    previous: string;
    next: string;
    reply: (name: string) => string;
    sendReply: string;
    dictate: string;
    replied: string;
    repliedQuietly: string;
    truncated: string;
    now: string;
    by: (name: string) => string;
    criteria: string;
    conform: string;
    notConform: string;
    noCriteria: string;
    noDescription: string;
    thread: string;
    tester: string;
    agent: string;
    team: string;
    waiting: string;
    /** Messages encore possibles avant une pause : raison, nombre, minutes à attendre une fois à zéro. */
    quota: (reason: "hour" | "ticket" | "unanswered", left: number, minutes: number) => string;
    alreadyAsked: string;
    answered: string;
    validate: string;
    validateAnyway: string;
    confirmFailed: (count: number) => string;
    ask: string;
    question: string;
    questionPlaceholder: string;
    send: string;
    bug: string;
    validated: (key?: string) => string;
    asked: string;
    askedQuietly: string;
    incomplete: string;
    sendError: string;
    loadError: string;
    needsIdentity: string;
    unavailable: string;
    gone: string;
    bugTitle: (key?: string) => string;
    bugSent: (key: string | undefined, agentNotified: boolean) => string;
  };
}

/** « 3 étapes, 1 requête en échec » : seulement ce qui existe. */
const counts = (items: [count: number, one: string, many: string][]) =>
  items
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count > 1 ? many : one}`)
    .join(", ");

const fr: Messages = {
  launcher: "Signaler",
  hint: "Dessinez une zone ou cliquez sur un élément",
  wholePage: "Page entière",
  delayed: (seconds) => `Dans ${seconds} s`,
  delayedHint: "Capture de la page entière après un décompte : le temps d'ouvrir un menu ou de survoler une info-bulle",
  countdown: (seconds) => `Capture dans ${seconds} s`,
  delayedLabel: "Page entière · capture différée",
  cancel: "Annuler",
  capturing: "Capture…",
  dialogTitle: "Nouveau retour",
  dialogSubtitle: (page) => `Sur la page ${page}`,
  close: "Fermer",
  type: "Type",
  types: { bug: "Bug", improvement: "Amélioration", idea: "Idée", question: "Question" },
  title: "Titre",
  titlePlaceholder: "Le problème ou l'idée en une phrase",
  titleOptional: "Facultatif : la dictée suffit",
  description: "Description",
  descriptionPlaceholder: "Ce que vous avez fait, ce que vous attendiez, ce qui s'est passé",
  descriptionPlaceholders: {
    improvement: "Ce qui gêne aujourd'hui, et ce que vous aimeriez à la place",
    idea: "À quoi ça servirait, et pour qui",
    question: "Ce que vous cherchez à faire ou à comprendre",
  },
  severity: "Gravité",
  severities: { blocking: "Bloquant", major: "Majeur", minor: "Mineur" },
  screenshot: "Capture",
  noScreenshot: "Capture indisponible sur cette page",
  removeScreenshot: "Retirer l'image",
  removeScreenshotHint: "Retirer l'image : l'élément et la légende restent joints",
  restoreScreenshot: "Remettre l'image",
  imageRemoved: "Image retirée : seul le contexte de la capture (page, élément) est joint.",
  captures: "Captures",
  captureN: (n, total) => `Capture ${n} sur ${total}`,
  addCapture: "Ajouter une capture",
  capturesCount: (count, max) => `${count} capture${count > 1 ? "s" : ""} sur ${max}`,
  capturesFull: (max) => `Maximum atteint : ${max} captures par retour. Supprimez-en une pour en ajouter une autre.`,
  noCaptures: "Aucune capture jointe. Ajoutez-en une, ou envoyez le retour tel quel.",
  deleteCapture: "Supprimer",
  captionPlaceholder: "Légende (facultatif)",
  captionLabel: (n) => `Légende de la capture ${n}`,
  minimize: "Réduire",
  move: "Déplacer",
  moveHint: "Glissez pour déplacer, ou utilisez les flèches du clavier. Double-clic : position d'origine",
  resizeHint: "Glissez pour déplacer. Pour changer la taille, étirez un côté ou le bas du panneau. Au clavier : les flèches, avec Maj pour la taille. Double-clic : place et taille d'origine",
  minimizeHint: "Réduire : naviguez dans l'application, puis reprenez ce retour depuis le bouton",
  resume: "Reprendre",
  resumeLabel: (captures) =>
    captures ? `Reprendre le retour en cours (${captures} capture${captures > 1 ? "s" : ""})` : "Reprendre le retour en cours",
  dictate: "Dicter",
  dictateHint: "Décrire le problème à voix haute : la transcription remplit le retour",
  dictationField: "Dictée (transcription, modifiable)",
  dictationMeta: (engine, duration) =>
    `${engine === "local" ? "Reconnue sur cet appareil" : engine === "hub" ? "Transcrite par le serveur de recette" : "Reconnue par le service en ligne du navigateur"} · ${duration}`,
  dictationLoadError: "La dictée n'a pas pu se charger. Réessayez.",
  areaLabel: (w, h) => `Zone ${w}×${h}`,
  elementLabel: "Élément",
  pageLabel: "Page entière",
  technical: "Joindre les étapes, les erreurs console et les requêtes en échec",
  technicalShow: "Voir",
  technicalHide: "Masquer",
  technicalDetails: "Voir ce qui est joint au retour",
  logs: { steps: "Étapes", console: "Console", network: "Requêtes en échec", error: "Erreur", warn: "Alerte", unreachable: "Injoignable" },
  stepTypes: { click: "Clic", input: "Saisie", change: "Choix", submit: "Envoi", navigate: "Page", key: "Touche" },
  attach: (items) => `Joindre ${items}`,
  technicalCount: (steps, console, network) =>
    counts([
      [steps, "étape", "étapes"],
      [console, "message console", "messages console"],
      [network, "requête en échec", "requêtes en échec"],
    ]),
  reporterName: "Votre nom",
  reporterEmail: "Votre e-mail",
  send: "Envoyer",
  sending: "Envoi…",
  creating: "Création du ticket…",
  sent: (key) => (key ? `Ticket ${key} créé` : "Ticket créé"),
  viewTicket: "Voir",
  error: "L'envoi a échoué. Vos saisies sont conservées, réessayez.",
  titleRequired: "Le titre est obligatoire.",
  keys: { Enter: "Entrée", Escape: "Échap" },
  annotate: "Annoter",
  annotateTitle: "Annoter la capture",
  annotateCanvas: "Capture à annoter : dessinez directement dessus",
  tools: { arrow: "Flèche", rect: "Rectangle", text: "Texte", blur: "Flou" },
  colors: { red: "Rouge", yellow: "Jaune", blue: "Bleu", black: "Noir" },
  color: "Couleur",
  undo: "Annuler la dernière modification",
  deleteShape: "Supprimer l'annotation sélectionnée",
  textSmaller: "Réduire le texte",
  textLarger: "Agrandir le texte",
  annotateHint: "Glissez pour déplacer, tirez les poignées pour orienter ou redimensionner, double-cliquez sur un texte pour le modifier. Suppr efface.",
  done: "Terminer",
  textPlaceholder: "Votre texte",
  annotateError: "L'éditeur d'annotations n'a pas pu s'ouvrir.",
  queued: "Envoyé dès que possible",
  queuedFailed: "Un retour en attente a été refusé par le serveur : il n'est pas parti.",
  existing: "Ajouter à un ticket existant",
  findLabel: "Chercher un ticket",
  findPlaceholder: "Numéro ou mots du titre",
  findHint: "Votre retour sera ajouté au ticket choisi, au lieu d'en créer un nouveau.",
  findNone: "Aucun ticket ouvert ne correspond.",
  findFound: (count) => (count > 1 ? `${count} tickets trouvés` : "1 ticket trouvé"),
  findError: "La recherche a échoué. Réessayez.",
  findClose: "Fermer la recherche",
  chosen: "Votre retour sera ajouté à ce ticket",
  unchoose: "Ne plus ajouter à ce ticket",
  addTo: (key) => (key ? `Ajouter à ${key}` : "Ajouter au ticket"),
  targetGone: "Ce ticket est introuvable, il a peut-être été supprimé. Choisissez-en un autre, ou retirez-le pour créer un ticket.",
  limit: {
    left: (count) => (count > 1 ? `${count} envois restants` : "1 envoi restant"),
    hint: (max, window, reset) =>
      `${max} envois au plus ${window === 60 ? "par heure" : `par période de ${span(window)}`}, pour éviter les envois en rafale.${reset ? ` Le compteur repart à zéro dans ${span(reset)}.` : ""}`,
    full: (minutes) => `Limite atteinte, ${span(minutes)}`,
    queued: (minutes) => `Limite d'envois atteinte : votre retour est gardé, il partira tout seul dans ${span(minutes)} environ.`,
    refused: (minutes) => `Limite d'envois atteinte. Réessayez dans ${span(minutes)}.`,
  },
  login: {
    title: "Connectez-vous avec Multica",
    text: "Vos retours partent sous votre compte. Déjà connecté à Multica ? Il suffit d'autoriser.",
    button: "Se connecter avec Multica",
    waiting: "En attente de Multica…",
    reopen: "Rouvrir la fenêtre",
    denied: "Vous avez refusé l'autorisation dans Multica.",
    forbidden: "Votre compte Multica n'a pas accès à cet espace de travail. Demandez une invitation à votre équipe.",
    blocked: "Votre navigateur a bloqué la fenêtre de Multica. Autorisez les fenêtres pour ce site, puis réessayez.",
    failed: "La connexion a échoué. Réessayez.",
    expired: "Votre connexion a expiré. Reconnectez-vous, puis renvoyez : votre retour est toujours là.",
    as: (name) => `Envoyé par ${name}`,
    logout: "Se déconnecter",
  },
  commented: (key) => (key ? `Ajouté au ticket ${key}` : "Ajouté au ticket existant"),
  mine: "Mes retours",
  mineSubtitle: "Signalés depuis ce navigateur",
  mineEmpty: "Aucun retour pour l'instant.",
  mineError: "Impossible de charger vos retours.",
  mineUnavailable: "Le suivi des retours n'est pas activé sur ce serveur.",
  retry: "Réessayer",
  loading: "Chargement…",
  newFeedback: "Nouveau retour",
  statuses: {
    open: "À faire",
    in_progress: "En cours",
    to_validate: "À valider",
    done: "Terminé",
    closed: "Fermé",
    unknown: "Inconnu",
  },
  validate: "Valider",
  stillBroken: "Toujours KO",
  reopenLabel: "Ce qui ne va toujours pas (facultatif)",
  reopenPlaceholder: "Ex. : le bouton ne fait toujours rien sur Firefox",
  validated: "Merci ! Ticket validé.",
  reopened: "Ticket renvoyé en correction.",
  actionError: "L'action a échoué, réessayez.",
  toValidate: (count) => (count > 1 ? `${count} retours à valider` : "1 retour à valider"),
  toValidateHint: (count) =>
    count > 1
      ? `${count} de vos retours sont prêts à valider. Cliquez, puis ouvrez « Mes retours ».`
      : "Un de vos retours est prêt à valider. Cliquez, puis ouvrez « Mes retours ».",
  review: {
    title: "Recette",
    hint: "Les tickets à vérifier : critères d'acceptation, validation, questions et bugs",
    toTest: (count) => (count > 1 ? `${count} tickets vous attendent` : "1 ticket vous attend"),
    back: "Retour à la liste",
    fold: "Replier le panneau",
    unfold: "Déplier le panneau",
    filter: "Filtrer les tickets",
    filters: { all: "Tous", test: "À tester", question: "Questions", bug: "Bugs", validated: "Validés" },
    states: {
      pending: "À tester",
      question: "Question en attente",
      answered: "Réponse reçue",
      bug: "Bug signalé",
      retest: "À retester",
      validated: "Validé",
    },
    started: (done, total) => `En cours ${done}/${total}`,
    startedHint: "Vous avez commencé à tester ce ticket",
    outcomes: { validated: "a validé", bug: "a signalé un bug" },
    progress: (done, total) => `${done} validé${done > 1 ? "s" : ""} sur ${total}`,
    empty: "Rien à recetter pour l'instant. Les tickets apparaîtront ici dès qu'ils arrivent dans la colonne.",
    emptyFilter: "Aucun ticket dans cette catégorie.",
    groups: {
      answered: "Réponses reçues",
      started: "En cours",
      retest: "À retester",
      pending: "À tester",
      question: "En attente de réponse",
      bug: "Bugs signalés",
      validated: "Validés",
    },
    page: (from, to, total) => `${from} à ${to} sur ${total}`,
    previous: "Page précédente",
    next: "Page suivante",
    reply: (name) => `Répondre à ${name}`,
    sendReply: "Envoyer la réponse",
    dictate: "Dicter le message",
    replied: "Réponse envoyée à l'agent.",
    repliedQuietly: "Réponse ajoutée au ticket. Aucun agent n'a été prévenu.",
    truncated: "La colonne contient d'autres tickets, plus anciens.",
    now: "à l'instant",
    by: (name) => `par ${name}`,
    criteria: "Critères d'acceptation",
    conform: "Conforme",
    notConform: "Non conforme",
    noCriteria: "Ce ticket n'a pas de critères d'acceptation : fiez-vous à sa description.",
    noDescription: "Pas de description.",
    thread: "Échanges",
    tester: "Testeur",
    agent: "Agent",
    team: "Équipe",
    waiting: "En attente de la réponse, elle s'affichera ici.",
    quota: (reason, left, minutes) => {
      const more = left > 1 ? `Encore ${left} messages possibles` : "Encore 1 message possible";
      if (left) return reason === "unanswered" ? `${more} avant d'avoir une réponse.` : `${more} pour l'instant${reason === "ticket" ? " sur ce ticket" : ""}.`;
      if (reason === "unanswered") return `Vos messages attendent une réponse. Vous pourrez écrire à nouveau dès qu'elle arrive, sinon dans ${span(minutes)}.`;
      return `${reason === "ticket" ? "Beaucoup de messages sur ce ticket" : "Beaucoup de messages en une heure"} : vous pourrez écrire à nouveau dans ${span(minutes)}.`;
    },
    alreadyAsked: "Ce message est déjà envoyé, la réponse s'affichera ici.",
    answered: "Une réponse est arrivée.",
    validate: "Valider",
    validateAnyway: "Valider quand même",
    confirmFailed: (count) =>
      `${count > 1 ? `${count} critères sont marqués non conformes` : "Un critère est marqué non conforme"}. Signalez plutôt un bug, ou validez quand même.`,
    ask: "Question",
    question: "Votre question",
    questionPlaceholder: "Ex. : est-ce normal que le total n'inclue pas la TVA ?",
    send: "Envoyer",
    bug: "Bug",
    validated: (key) => `${key ?? "Ticket"} validé, le commentaire est posté.`,
    asked: "Question envoyée à l'agent.",
    askedQuietly: "Question postée dans le ticket, mais aucun agent n'a été appelé.",
    incomplete: "Commentaire posté, mais le ticket n'a pas changé de colonne : prévenez l'équipe.",
    sendError: "L'envoi a échoué. Réessayez.",
    loadError: "Impossible de charger les tickets.",
    needsIdentity: "La recette est réservée aux testeurs identifiés : connectez-vous à l'application, ou demandez l'accès à l'équipe.",
    unavailable: "La recette n'est pas activée sur ce serveur.",
    gone: "Ce ticket n'est plus à recetter.",
    bugTitle: (key) => (key ? `Bug sur ${key}` : "Bug sur ce ticket"),
    bugSent: (key, agentNotified) => `Bug ajouté à ${key ?? "ce ticket"}${agentNotified ? ", l'agent est prévenu" : ""}`,
  },
};

const en: Messages = {
  launcher: "Feedback",
  hint: "Draw an area or click an element",
  wholePage: "Whole page",
  delayed: (seconds) => `In ${seconds} s`,
  delayedHint: "Captures the whole page after a countdown: time to open a menu or hover a tooltip",
  countdown: (seconds) => `Capturing in ${seconds} s`,
  delayedLabel: "Whole page · delayed capture",
  cancel: "Cancel",
  capturing: "Capturing…",
  dialogTitle: "New feedback",
  dialogSubtitle: (page) => `On ${page}`,
  close: "Close",
  type: "Type",
  types: { bug: "Bug", improvement: "Improvement", idea: "Idea", question: "Question" },
  title: "Title",
  titlePlaceholder: "The issue or idea in one sentence",
  titleOptional: "Optional: the dictation is enough",
  description: "Description",
  descriptionPlaceholder: "What you did, what you expected, what happened",
  descriptionPlaceholders: {
    improvement: "What gets in the way today, and what you would like instead",
    idea: "What it would be useful for, and for whom",
    question: "What you are trying to do or understand",
  },
  severity: "Severity",
  severities: { blocking: "Blocking", major: "Major", minor: "Minor" },
  screenshot: "Screenshot",
  noScreenshot: "Screenshot unavailable on this page",
  removeScreenshot: "Remove image",
  removeScreenshotHint: "Remove image: the element and caption stay attached",
  restoreScreenshot: "Restore image",
  imageRemoved: "Image removed: only the screenshot's context (page, element) is attached.",
  captures: "Screenshots",
  captureN: (n, total) => `Screenshot ${n} of ${total}`,
  addCapture: "Add a screenshot",
  capturesCount: (count, max) => `${count} of ${max} screenshots`,
  capturesFull: (max) => `Limit reached: ${max} screenshots per report. Delete one to add another.`,
  noCaptures: "No screenshot attached. Add one, or send the report as is.",
  deleteCapture: "Delete",
  captionPlaceholder: "Caption (optional)",
  captionLabel: (n) => `Caption for screenshot ${n}`,
  minimize: "Minimize",
  move: "Move",
  moveHint: "Drag to move, or use the arrow keys. Double-click: original position",
  resizeHint: "Drag to move. To change the size, stretch a side or the bottom of the panel. With the keyboard: arrow keys, plus Shift for the size. Double-click: original position and size",
  minimizeHint: "Minimize: browse the app, then resume this report from the button",
  resume: "Resume",
  resumeLabel: (captures) =>
    captures ? `Resume report in progress (${captures} screenshot${captures > 1 ? "s" : ""})` : "Resume report in progress",
  dictate: "Dictate",
  dictateHint: "Describe the issue out loud: the transcript fills in the report",
  dictationField: "Dictation (transcript, editable)",
  dictationMeta: (engine, duration) =>
    `${engine === "local" ? "Recognized on this device" : engine === "hub" ? "Transcribed by the feedback server" : "Recognized by the browser's online service"} · ${duration}`,
  dictationLoadError: "Dictation couldn't load. Try again.",
  areaLabel: (w, h) => `Area ${w}×${h}`,
  elementLabel: "Element",
  pageLabel: "Whole page",
  technical: "Attach steps, console errors and failed requests",
  technicalShow: "View",
  technicalHide: "Hide",
  technicalDetails: "See what is attached to the report",
  logs: { steps: "Steps", console: "Console", network: "Failed requests", error: "Error", warn: "Warning", unreachable: "Unreachable" },
  stepTypes: { click: "Click", input: "Input", change: "Change", submit: "Submit", navigate: "Page", key: "Key" },
  attach: (items) => `Attach ${items}`,
  technicalCount: (steps, console, network) =>
    counts([
      [steps, "step", "steps"],
      [console, "console message", "console messages"],
      [network, "failed request", "failed requests"],
    ]),
  reporterName: "Your name",
  reporterEmail: "Your email",
  send: "Send",
  sending: "Sending…",
  creating: "Creating the ticket…",
  sent: (key) => (key ? `Ticket ${key} created` : "Ticket created"),
  viewTicket: "Open",
  error: "Sending failed. Your input is kept, please retry.",
  titleRequired: "Title is required.",
  keys: { Enter: "Enter", Escape: "Escape" },
  annotate: "Annotate",
  annotateTitle: "Annotate screenshot",
  annotateCanvas: "Screenshot to annotate: draw directly on it",
  tools: { arrow: "Arrow", rect: "Rectangle", text: "Text", blur: "Blur" },
  colors: { red: "Red", yellow: "Yellow", blue: "Blue", black: "Black" },
  color: "Colour",
  undo: "Undo last change",
  deleteShape: "Delete selected annotation",
  textSmaller: "Smaller text",
  textLarger: "Larger text",
  annotateHint: "Drag to move, pull the handles to rotate or resize, double-click text to edit it. Delete removes.",
  done: "Done",
  textPlaceholder: "Your text",
  annotateError: "The annotation editor could not be opened.",
  queued: "Will be sent as soon as possible",
  queuedFailed: "A pending report was refused by the server: it was not sent.",
  existing: "Add to an existing ticket",
  findLabel: "Find a ticket",
  findPlaceholder: "Number or words from the title",
  findHint: "Your feedback will be added to the chosen ticket instead of creating a new one.",
  findNone: "No open ticket matches.",
  findFound: (count) => (count > 1 ? `${count} tickets found` : "1 ticket found"),
  findError: "The search failed. Try again.",
  findClose: "Close the search",
  chosen: "Your feedback will be added to this ticket",
  unchoose: "Don't add to this ticket",
  addTo: (key) => (key ? `Add to ${key}` : "Add to the ticket"),
  targetGone: "This ticket can't be found, it may have been deleted. Choose another one, or remove it to create a ticket.",
  limit: {
    left: (count) => (count > 1 ? `${count} reports left` : "1 report left"),
    hint: (max, window, reset) => `At most ${max} reports ${window === 60 ? "per hour" : `every ${span(window)}`}, to avoid floods.${reset ? ` The counter resets in ${span(reset)}.` : ""}`,
    full: (minutes) => `Limit reached, ${span(minutes)}`,
    queued: (minutes) => `Report limit reached: your feedback is kept and will be sent by itself in about ${span(minutes)}.`,
    refused: (minutes) => `Report limit reached. Try again in ${span(minutes)}.`,
  },
  login: {
    title: "Sign in with Multica",
    text: "Your feedback is sent under your account. Already signed in to Multica? Just authorize.",
    button: "Sign in with Multica",
    waiting: "Waiting for Multica…",
    reopen: "Reopen the window",
    denied: "You declined the authorization in Multica.",
    forbidden: "Your Multica account has no access to this workspace. Ask your team for an invitation.",
    blocked: "Your browser blocked the Multica window. Allow pop-ups for this site, then try again.",
    failed: "Sign-in failed. Try again.",
    expired: "Your session has expired. Sign in again, then resend: your feedback is still here.",
    as: (name) => `Sent by ${name}`,
    logout: "Sign out",
  },
  commented: (key) => (key ? `Added to ticket ${key}` : "Added to the existing ticket"),
  mine: "My feedback",
  mineSubtitle: "Reported from this browser",
  mineEmpty: "No feedback yet.",
  mineError: "Couldn't load your feedback.",
  mineUnavailable: "Feedback tracking isn't enabled on this server.",
  retry: "Retry",
  loading: "Loading…",
  newFeedback: "New feedback",
  statuses: {
    open: "To do",
    in_progress: "In progress",
    to_validate: "To validate",
    done: "Done",
    closed: "Closed",
    unknown: "Unknown",
  },
  validate: "Validate",
  stillBroken: "Still broken",
  reopenLabel: "What's still wrong (optional)",
  reopenPlaceholder: "E.g. the button still does nothing on Firefox",
  validated: "Thanks! Ticket validated.",
  reopened: "Ticket sent back for a fix.",
  actionError: "The action failed, please retry.",
  toValidate: (count) => (count > 1 ? `${count} items to validate` : "1 item to validate"),
  toValidateHint: (count) =>
    count > 1
      ? `${count} of your reports are ready to validate. Click, then open “My feedback”.`
      : "One of your reports is ready to validate. Click, then open “My feedback”.",
  review: {
    title: "Review",
    hint: "Tickets to check: acceptance criteria, sign-off, questions and bugs",
    toTest: (count) => (count > 1 ? `${count} tickets are waiting for you` : "1 ticket is waiting for you"),
    back: "Back to the list",
    fold: "Collapse the panel",
    unfold: "Expand the panel",
    filter: "Filter tickets",
    filters: { all: "All", test: "To test", question: "Questions", bug: "Bugs", validated: "Validated" },
    states: {
      pending: "To test",
      question: "Question pending",
      answered: "Answer received",
      bug: "Bug reported",
      retest: "To retest",
      validated: "Validated",
    },
    started: (done, total) => `In progress ${done}/${total}`,
    startedHint: "You have started testing this ticket",
    outcomes: { validated: "validated", bug: "reported a bug" },
    progress: (done, total) => `${done} of ${total} validated`,
    empty: "Nothing to review yet. Tickets show up here as soon as they reach the column.",
    emptyFilter: "No ticket in this category.",
    groups: {
      answered: "Answers received",
      started: "In progress",
      retest: "To retest",
      pending: "To test",
      question: "Waiting for an answer",
      bug: "Bugs reported",
      validated: "Validated",
    },
    page: (from, to, total) => `${from} to ${to} of ${total}`,
    previous: "Previous page",
    next: "Next page",
    reply: (name) => `Reply to ${name}`,
    sendReply: "Send the reply",
    dictate: "Dictate the message",
    replied: "Reply sent to the agent.",
    repliedQuietly: "Reply added to the ticket. No agent was notified.",
    truncated: "The column holds more, older tickets.",
    now: "just now",
    by: (name) => `by ${name}`,
    criteria: "Acceptance criteria",
    conform: "Pass",
    notConform: "Fail",
    noCriteria: "This ticket has no acceptance criteria: rely on its description.",
    noDescription: "No description.",
    thread: "Discussion",
    tester: "Tester",
    agent: "Agent",
    team: "Team",
    waiting: "Waiting for the answer, it will show up here.",
    quota: (reason, left, minutes) => {
      const more = left > 1 ? `${left} more messages` : "1 more message";
      if (left) return reason === "unanswered" ? `${more} possible before an answer.` : `${more} possible for now${reason === "ticket" ? " on this ticket" : ""}.`;
      if (reason === "unanswered") return `Your messages are waiting for an answer. You can write again as soon as it arrives, or in ${span(minutes)}.`;
      return `${reason === "ticket" ? "Many messages on this ticket" : "Many messages in an hour"}: you can write again in ${span(minutes)}.`;
    },
    alreadyAsked: "This message is already sent, the answer will show up here.",
    answered: "An answer has arrived.",
    validate: "Validate",
    validateAnyway: "Validate anyway",
    confirmFailed: (count) =>
      `${count > 1 ? `${count} criteria are marked as failed` : "One criterion is marked as failed"}. Report a bug instead, or validate anyway.`,
    ask: "Question",
    question: "Your question",
    questionPlaceholder: "E.g. is it expected that the total excludes VAT?",
    send: "Send",
    bug: "Bug",
    validated: (key) => `${key ?? "Ticket"} validated, the comment is posted.`,
    asked: "Question sent to the agent.",
    askedQuietly: "Question posted on the ticket, but no agent was called.",
    incomplete: "Comment posted, but the ticket didn't change column: tell the team.",
    sendError: "Sending failed. Please try again.",
    loadError: "Couldn't load the tickets.",
    needsIdentity: "Review is for identified testers only: sign in to the app, or ask the team for access.",
    unavailable: "Review isn't enabled on this server.",
    gone: "This ticket is no longer up for review.",
    bugTitle: (key) => (key ? `Bug on ${key}` : "Bug on this ticket"),
    bugSent: (key, agentNotified) => `Bug added to ${key ?? "this ticket"}${agentNotified ? ", the agent has been notified" : ""}`,
  },
};

const catalogs: Record<Locale, Messages> = { fr, en };

export function resolveLocale(locale?: Locale): Locale {
  if (locale) return locale;
  const lang = typeof navigator === "undefined" ? "en" : navigator.language;
  return lang.toLowerCase().startsWith("fr") ? "fr" : "en";
}

export function messages(locale: Locale): Messages {
  return catalogs[locale];
}
