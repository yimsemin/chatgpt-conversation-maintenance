// 테마 저장·적용과 설정 아이콘을 맡는 공용 브라우저 스크립트. 기준: docs/shared-theme.md
// 빌드(shared/language/build.mjs)가 <앱>/subproject/preferences.js로 복사하고 각 페이지의 <head>에 연결한다.
(() => {
  const script = document.currentScript;

  // 테마를 제공하는 앱에서만 동작한다. 화면을 그리기 전에 적용해 밝은 화면이 먼저 보이지 않게 한다.
  function mountTheme() {
    const KEY = "subproject.theme";
    const CHOICES = ["system", "light", "dark"];
    const media = matchMedia("(prefers-color-scheme: dark)");
    const listeners = new Set();
    const load = (key) => {
      try { return localStorage.getItem(key); } catch { return null; }
    };
    // 공용 저장값이 생기기 전에 앱이 따로 기억한 테마를 이어받는다.
    const stored = () => [load(KEY), script.dataset.legacyThemeKey ? load(script.dataset.legacyThemeKey) : null]
      .find((value) => CHOICES.includes(value)) ?? "system";
    let preference = stored();
    const current = () => preference === "system" ? (media.matches ? "dark" : "light") : preference;
    function apply() {
      const before = document.documentElement.dataset.theme;
      document.documentElement.dataset.theme = current();
      for (const picker of document.querySelectorAll("select[data-sp-tool-theme]")) {
        if (picker.value !== preference) picker.value = preference;
      }
      if (before !== undefined && before !== current()) for (const listener of listeners) listener(current());
    }
    function choose(value) {
      if (!CHOICES.includes(value)) return;
      preference = value;
      try { localStorage.setItem(KEY, value); } catch { /* 이 탭에는 그대로 적용한다. */ }
      apply();
    }
    apply();
    media.addEventListener("change", apply);
    window.addEventListener("storage", (event) => {
      if (event.key !== KEY && event.key !== null) return;
      preference = stored();
      apply();
    });
    document.addEventListener("change", (event) => {
      if (event.target.matches?.("select[data-sp-tool-theme]")) choose(event.target.value);
    }, { capture: true });
    document.addEventListener("DOMContentLoaded", apply, { once: true });
    return Object.freeze({
      // 사용자가 고른 값(system·light·dark)과 실제로 적용된 밝기(light·dark)
      preference: () => preference,
      current,
      choose,
      // 적용된 밝기가 바뀐 뒤 부른다. 캔버스처럼 CSS 변수로 다시 그려지지 않는 화면에 쓴다.
      onChange(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
  }
  if ("theme" in script.dataset) globalThis.subProjectTheme = mountTheme();

  // 모든 .sp-tool-preferences에서 테마·언어 선택 상자를 아이콘 컨트롤로 바꿔 보여 준다.
  // 컨트롤은 <sp-preference>의 Shadow DOM에 그려 앱의 button·div 규칙이 닿지 않는다. 앱은 --sp-pref-* 색만 정한다.
  // 선택 상자는 데이터 창구로 남는다: 컨트롤이 값을 넣고 change를 보내므로 앱 코드는 그대로이고,
  // 스크립트가 실패하면 선택 상자가 그대로 보인다. 라벨은 앱이 번역한 선택 상자의 문구를 읽는다.
  // 아이콘: Lucide (ISC License, Copyright (c) Lucide Icons and Contributors)
  const icons = {
    system: [["rect", { width: 20, height: 14, x: 2, y: 3, rx: 2 }], ["path", { d: "M8 21h8" }], ["path", { d: "M12 17v4" }]],
    light: [["circle", { cx: 12, cy: 12, r: 4 }], ...["M12 2v2", "M12 20v2", "m4.93 4.93 1.41 1.41", "m17.66 17.66 1.41 1.41", "M2 12h2",
      "M20 12h2", "m6.34 17.66-1.41 1.41", "m19.07 4.93-1.41 1.41"].map((d) => ["path", { d }])],
    dark: [["path", { d: "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401" }]],
    language: [["circle", { cx: 12, cy: 12, r: 10 }], ["path", { d: "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" }], ["path", { d: "M2 12h20" }]],
    check: [["path", { d: "M20 6 9 17l-5-5" }]],
  };
  const make = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  };
  const icon = (name) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    for (const [attr, value] of Object.entries({ viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" })) svg.setAttribute(attr, value);
    for (const [tag, attrs] of icons[name]) {
      const shape = document.createElementNS(ns, tag);
      for (const [attr, value] of Object.entries(attrs)) shape.setAttribute(attr, value);
      svg.append(shape);
    }
    return svg;
  };
  // 프로그램이 value를 바꿔도(언어·테마 복원 등) 컨트롤이 따라가도록 한다.
  const watch = (select, render) => {
    const base = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
    Object.defineProperty(select, "value", {
      configurable: true,
      get() { return base.get.call(this); },
      set(value) { base.set.call(this, value); render(); },
    });
    new MutationObserver(render).observe(select, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-label"] });
  };
  const labelOf = (select) => select.getAttribute("aria-label") ?? "";
  const styles = `
    :host { display: block; flex: none; --size: 44px; --fg: var(--sp-pref-fg, var(--text, CanvasText));
      --edge: var(--sp-pref-border, var(--panel-border, var(--border, var(--line, ButtonBorder))));
      --bg: var(--sp-pref-bg, var(--panel-control, var(--control, var(--input-bg, var(--surface, Canvas)))));
      --accent-color: var(--sp-pref-accent, var(--accent, Highlight)); }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .picker-button, .menu { border: 1px solid var(--edge); background: var(--bg); color: var(--fg); }
    button { display: grid; place-items: center; border: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
    .picker { position: relative; }
    .picker-button { inline-size: var(--size); block-size: var(--size); border-radius: 10px; }
    svg { inline-size: 20px; block-size: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .menu { position: absolute; inset-block-start: calc(100% + 6px); inset-inline-end: 0; z-index: 20; min-inline-size: 150px;
      padding: 4px; border-radius: 12px; box-shadow: 0 8px 24px rgb(0 0 0 / 16%); }
    .menu[hidden] { display: none; }
    .menu button { display: flex; align-items: center; justify-content: space-between; gap: 16px; inline-size: 100%;
      min-block-size: var(--size); padding: 0 12px; border-radius: 8px; font-weight: 500; text-align: start; }
    .menu button:hover, .menu button:focus-visible { background: color-mix(in srgb, var(--fg) 8%, transparent); }
    .menu button[aria-checked="false"] svg { visibility: hidden; }
    .menu button[aria-checked="true"] { color: var(--accent-color); }
    button:focus-visible { outline: 2px solid var(--accent-color); outline-offset: 2px; }
  `;
  let sheet;
  // 선택 상자 뒤에 격리 영역을 만들고 컨트롤을 넣는다.
  const isolate = (select, control) => {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(styles);
    }
    const host = make("sp-preference");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.adoptedStyleSheets = [sheet];
    shadow.append(control);
    // 바깥에서는 누른 버튼이 보이지 않으므로, 버튼을 누르는 키가 앱 단축키까지 가지 않게 한다.
    shadow.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") event.stopPropagation();
    });
    select.after(host);
    return host;
  };
  // 선택 상자를 숨기고 컨트롤을 그린 뒤 값 변경을 따라가게 한다.
  const attach = (select, render) => {
    select.hidden = true;
    select.dataset.spEnhanced = "";
    watch(select, render);
    render();
  };
  const choose = (select, value) => {
    if (select.value === value) return;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };

  // 버튼 하나와 선택 메뉴. iconOf는 현재 값에 맞는 버튼 아이콘 이름을 돌려준다.
  function mountPicker(select, iconOf) {
    const wrap = make("div", { class: "picker" });
    const trigger = make("button", { type: "button", class: "picker-button", "aria-haspopup": "menu", "aria-expanded": "false" });
    const menu = make("div", { class: "menu", role: "menu", hidden: "" });
    wrap.append(trigger, menu);
    isolate(select, wrap);
    const items = () => [...menu.querySelectorAll("button")];
    function close(refocus) {
      if (menu.hidden) return;
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      if (refocus) trigger.focus();
    }
    function open() {
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      (items().find((item) => item.getAttribute("aria-checked") === "true") ?? items()[0])?.focus();
    }
    function render() {
      const current = select.selectedOptions[0]?.textContent ?? "";
      trigger.setAttribute("aria-label", `${labelOf(select)}: ${current}`);
      trigger.title = current;
      trigger.replaceChildren(icon(iconOf(select.value)));
      menu.setAttribute("aria-label", labelOf(select));
      menu.replaceChildren(...[...select.options].map((option) => {
        const checked = option.value === select.value;
        const item = make("button", { type: "button", role: "menuitemradio", "aria-checked": String(checked), lang: option.lang || "" },
          make("span", {}, option.textContent), icon("check"));
        item.addEventListener("click", () => { choose(select, option.value); close(true); });
        return item;
      }));
    }
    trigger.addEventListener("click", () => (menu.hidden ? open() : close(false)));
    menu.addEventListener("keydown", (event) => {
      const list = items();
      const at = list.indexOf(wrap.getRootNode().activeElement);
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step) list[(at + step + list.length) % list.length].focus();
      else if (event.key === "Home") list[0].focus();
      else if (event.key === "End") list.at(-1).focus();
      else if (event.key === "Escape") close(true);
      else if (event.key === "Tab") close(false);
      else return;
      if (event.key !== "Tab") event.preventDefault();
    });
    trigger.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); if (menu.hidden) open(); }
    });
    const outside = (event) => {
      if (!wrap.isConnected) document.removeEventListener("pointerdown", outside);
      else if (!event.composedPath().includes(wrap)) close(false);
    };
    document.addEventListener("pointerdown", outside);
    attach(select, render);
  }

  const controlSelector = ".sp-tool-preferences select:is([data-sp-tool-theme], [data-sp-tool-language]):not([data-sp-enhanced])";
  function mountControl(select) {
    if (select.hasAttribute("data-sp-enhanced")) return;
    if (select.hasAttribute("data-sp-tool-theme")) {
      if (globalThis.subProjectTheme) select.value = globalThis.subProjectTheme.preference();
      mountPicker(select, (value) => value);
    } else {
      if (globalThis.subProjectLanguage) select.value = globalThis.subProjectLanguage.current();
      mountPicker(select, () => "language");
    }
  }

  // 나중에 그리는 설정은 새로 추가된 영역에서만 찾는다.
  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll(controlSelector).forEach(mountControl);
    new MutationObserver((records) => {
      for (const { addedNodes } of records) {
        for (const node of addedNodes) {
          if (!(node instanceof HTMLElement) || !node.isConnected) continue;
          if (node.matches(controlSelector)) mountControl(node);
          node.querySelectorAll(controlSelector).forEach(mountControl);
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }, { once: true });
})();
