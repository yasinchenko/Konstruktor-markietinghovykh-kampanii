import { afterEach, describe, expect, it, vi } from "vitest";
import { protectEditorNavigation } from "../../artifacts/campaign-studio/lib/navigation-guard";
import { navGuard } from "../../artifacts/campaign-studio/lib/util";

afterEach(() => { navGuard.dirty = false; vi.unstubAllGlobals(); });

describe("защита несохранённых правок при навигации", () => {
  it("отменяет Back до ухода со страницы и оставляет правки", () => {
    const navigation = new EventTarget();
    const win = Object.assign(new EventTarget(), { navigation, confirm: vi.fn(() => false) });
    vi.stubGlobal("window", win);
    const cleanup = protectEditorNavigation();
    navGuard.dirty = true;
    const event = Object.assign(new Event("navigate", { cancelable: true }), {
      navigationType: "traverse", destination: { sameDocument: true },
    });
    expect(navigation.dispatchEvent(event)).toBe(false);
    expect(navGuard.dirty).toBe(true);
    expect(win.confirm).toHaveBeenCalledOnce();
    cleanup();
  });

  it("разрешает подтверждённый уход и чистый Back без предупреждения", () => {
    const navigation = new EventTarget();
    const win = Object.assign(new EventTarget(), { navigation, confirm: vi.fn(() => true) });
    vi.stubGlobal("window", win);
    const cleanup = protectEditorNavigation();
    const back = () => Object.assign(new Event("navigate", { cancelable: true }), {
      navigationType: "traverse", destination: { sameDocument: true },
    });
    expect(navigation.dispatchEvent(back())).toBe(true);
    expect(win.confirm).not.toHaveBeenCalled();
    navGuard.dirty = true;
    expect(navigation.dispatchEvent(back())).toBe(true);
    cleanup();
    expect(navigation.dispatchEvent(back())).toBe(true);
    expect(win.confirm).toHaveBeenCalledOnce();
  });

  it("закрытие или перезагрузка грязной страницы вызывает нативное предупреждение", () => {
    const win = Object.assign(new EventTarget(), { navigation: new EventTarget() });
    vi.stubGlobal("window", win);
    const cleanup = protectEditorNavigation();
    navGuard.dirty = true;
    const event = new Event("beforeunload", { cancelable: true });
    expect(win.dispatchEvent(event)).toBe(false);
    cleanup();
  });

  it("в старом браузере отмена Back восстанавливает историю, сохраняя состояние Next", () => {
    const win = Object.assign(new EventTarget(), { confirm: vi.fn(() => false) });
    const h = {
      state: { __NA: true, tree: ["next"] },
      pushState: vi.fn(function (state) { h.state = state; }),
      back: vi.fn(), forward: vi.fn(),
    };
    vi.stubGlobal("window", win); vi.stubGlobal("history", h);
    vi.stubGlobal("location", { href: "https://test.invalid/campaigns/test" });
    let cleanup = protectEditorNavigation();
    expect(h.pushState).toHaveBeenCalledWith(expect.objectContaining({ __NA: true, tree: ["next"] }), "", expect.any(String));
    cleanup();
    cleanup = protectEditorNavigation(); // React Strict Mode must not add a second sentinel.
    expect(h.pushState).toHaveBeenCalledOnce();
    navGuard.dirty = true;
    win.dispatchEvent(new Event("popstate"));
    expect(h.forward).toHaveBeenCalledOnce();
    win.dispatchEvent(new Event("popstate")); // restored sentinel
    expect(win.confirm).toHaveBeenCalledOnce();
    cleanup();
  });
});
