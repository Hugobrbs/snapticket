import { describe, expect, it } from "vitest";
import { createApp, createSSRApp, defineComponent, h, nextTick, reactive, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { SnapticketPlugin, useSnapticket, type SnapticketHandle } from "./index";

const widgets = () => document.querySelectorAll("snapticket-widget");
const mountPoint = () => {
  const el = document.createElement("div");
  document.body.append(el);
  return el;
};

describe("SnapticketPlugin", () => {
  it("monte le widget, suit les options réactives et le retire au démontage de l'app", async () => {
    const options = reactive({ endpoint: "/api/s", project: "demo", user: { name: "Ada" }, locale: "fr" as "fr" | "en" });
    let handle: SnapticketHandle | null = null;
    const app = createApp(
      defineComponent({
        setup() {
          handle = useSnapticket();
          return () => h("div");
        },
      }),
    );
    app.use(SnapticketPlugin, options);
    app.mount(mountPoint());

    const first = widgets()[0];
    expect(widgets()).toHaveLength(1);

    options.user = { name: "Grace" };
    await nextTick();
    expect(widgets()[0]).toBe(first);

    options.locale = "en";
    await nextTick();
    expect(widgets()).toHaveLength(1);
    expect(widgets()[0]).not.toBe(first);

    handle!.open();
    expect(widgets()[0]!.shadowRoot!.querySelector(".overlay")).not.toBeNull();
    handle!.close();

    app.unmount();
    expect(widgets()).toHaveLength(0);
  });

  it("respecte enabled", async () => {
    const enabled = ref(false);
    const app = createApp({ render: () => null });
    app.use(SnapticketPlugin, () => ({ endpoint: "/api/s", project: "demo", enabled: enabled.value }));
    app.mount(mountPoint());
    expect(widgets()).toHaveLength(0);
    enabled.value = true;
    await nextTick();
    expect(widgets()).toHaveLength(1);
    app.unmount();
    expect(widgets()).toHaveLength(0);
  });
});

describe("useSnapticket(options)", () => {
  it("vit le temps du composant", async () => {
    const show = ref(true);
    const Child = defineComponent({
      setup() {
        useSnapticket({ endpoint: "/api/s", project: "demo" });
        return () => null;
      },
    });
    const app = createApp({ render: () => (show.value ? h(Child) : null) });
    app.mount(mountPoint());
    expect(widgets()).toHaveLength(1);
    show.value = false;
    await nextTick();
    expect(widgets()).toHaveLength(0);
    app.unmount();
  });

  it("ne monte rien pendant le rendu serveur", async () => {
    const app = createSSRApp(
      defineComponent({
        setup() {
          useSnapticket({ endpoint: "/api/s", project: "demo" });
          return () => h("p", "ok");
        },
      }),
    );
    expect(await renderToString(app)).toBe("<p>ok</p>");
    expect(widgets()).toHaveLength(0);
  });

  it("explique l'oubli du plugin", () => {
    const app = createApp(
      defineComponent({
        setup() {
          useSnapticket();
          return () => null;
        },
      }),
    );
    app.config.warnHandler = () => {};
    expect(() => app.mount(mountPoint())).toThrow(/SnapticketPlugin/);
  });
});
