// Outils partagés par les tests (jamais importés par le code du paquet).
import { vi } from "vitest";

export const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const shadow = () => document.querySelector("snapticket-widget")!.shadowRoot!;
export const $ = <T extends Element = HTMLElement>(selector: string) => shadow().querySelector<T>(selector)!;
export const $$ = <T extends Element = HTMLElement>(selector: string) => Array.from(shadow().querySelectorAll<T>(selector));

export function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}

export const submitForm = () => $<HTMLFormElement>(".dialog form").dispatchEvent(new Event("submit", { cancelable: true }));

/** Bouton du widget par son texte visible. */
export const button = (text: string) =>
  $$<HTMLButtonElement>("button").find((el) => el.textContent?.trim() === text) ?? null;

export const fakeScreenshot = (url = "blob:test") => ({
  blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" }),
  url,
  width: 100,
  height: 100,
});

export type FetchHandler = (url: URL, init: RequestInit) => Promise<Response> | Response;

/**
 * fetch simulé : les envois de rapport vont à `report`, les actions (?action=similar, mine…) à `actions`
 * (défaut : 404, comme un serveur qui ne les connaît pas).
 */
export function routed(report: FetchHandler, actions: FetchHandler = () => Response.json({ error: "inconnu" }, { status: 404 })) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return url.searchParams.has("action") ? actions(url, init ?? {}) : report(url, init ?? {});
  });
}

type Calls = { mock: { calls: unknown[][] } };

/** Appels d'une action (?action=…), ou des envois de rapport (action absente). */
export const callsTo = (mock: Calls, action: string | null) =>
  mock.mock.calls.filter(([url]) => new URL(String(url)).searchParams.get("action") === action) as Array<[string, RequestInit]>;

export const jsonBody = (init: RequestInit) => JSON.parse(String(init.body));
export const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

export async function reportOf(init: RequestInit) {
  return JSON.parse(await ((init.body as FormData).get("report") as Blob).text());
}

/** Promesse résolue de l'extérieur. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

// -----------------------------------------------------------------------------
// IndexedDB minimal : open (avec montée de version), un magasin à keyPath, getAll / put / delete.
// Les valeurs sont clonées comme le ferait le navigateur (structuredClone).
// -----------------------------------------------------------------------------

interface FakeStore {
  keyPath: string;
  data: Map<string, unknown>;
}

export function fakeIndexedDB() {
  const databases = new Map<string, Map<string, FakeStore>>();
  const later = (fn: () => void) => setTimeout(fn, 0);

  const database = (stores: Map<string, FakeStore>) => ({
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore(name: string, options: { keyPath: string }) {
      stores.set(name, { keyPath: options.keyPath, data: new Map() });
    },
    transaction(name: string) {
      const store = stores.get(name)!;
      const tx: Record<string, unknown> & { oncomplete?: () => void } = {};
      const request = (run: () => unknown) => {
        const req = { result: run(), error: null };
        later(() => tx.oncomplete?.());
        return req;
      };
      tx.objectStore = () => ({
        getAll: () => request(() => [...store.data.values()].map((value) => structuredClone(value))),
        put: (value: Record<string, unknown>) =>
          request(() => {
            store.data.set(String(value[store.keyPath]), structuredClone(value));
            return value[store.keyPath];
          }),
        delete: (key: string) => request(() => store.data.delete(key)),
      });
      return tx;
    },
    close() {},
  });

  const factory = {
    open(name: string) {
      const request: Record<string, unknown> & { onupgradeneeded?: () => void; onsuccess?: () => void } = {
        result: undefined,
        error: null,
      };
      later(() => {
        const fresh = !databases.has(name);
        if (fresh) databases.set(name, new Map());
        request.result = database(databases.get(name)!);
        if (fresh) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };

  return {
    factory: factory as unknown as IDBFactory,
    /** Contenu de la file (snapticket-outbox / reports). */
    items: () => [...(databases.get("snapticket-outbox")?.get("reports")?.data.values() ?? [])] as Array<Record<string, unknown>>,
  };
}
