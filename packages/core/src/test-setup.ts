// Chargé avant chaque fichier de tests (vitest.config.ts).
import { afterEach } from "vitest";
import { resetRecorder } from "./context";

// L'enregistreur est partagé par la page (globalThis) et survit 10 s au dernier widget : chaque test repart
// d'un enregistreur arrêté et d'un historique vide (mémoire et sessionStorage).
afterEach(() => resetRecorder());
