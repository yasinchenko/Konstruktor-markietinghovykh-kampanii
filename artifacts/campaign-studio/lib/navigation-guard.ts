import { confirmLeave, navGuard } from "./util";

type NavigateEvent = Event & {
  navigationType: string;
  destination: { sameDocument: boolean };
};
type NavigationWindow = Window & { navigation?: EventTarget };

/** Cancel history traversal before Next unmounts the editor, not after popstate. */
export function protectEditorNavigation(): () => void {
  const unload = (event: BeforeUnloadEvent) => {
    if (navGuard.dirty) { event.preventDefault(); event.returnValue = ""; }
  };
  window.addEventListener("beforeunload", unload);
  const navigation = (window as NavigationWindow).navigation;
  if (navigation) {
    const navigate = (event: Event) => {
      const e = event as NavigateEvent;
      if (e.navigationType === "traverse" && e.destination.sameDocument && e.cancelable && !confirmLeave()) {
        e.preventDefault();
      }
    };
    navigation.addEventListener("navigate", navigate);
    return () => {
      navigation.removeEventListener("navigate", navigate);
      window.removeEventListener("beforeunload", unload);
    };
  }

  // Older browsers: a same-URL sentinel catches Back before it reaches Next.
  // Preserve Next's internal history state; never replace it with our own shape.
  if (!history.state?.campoGuard) {
    history.pushState({ ...history.state, campoGuard: true }, "", location.href);
  }
  let restoring = false;
  const pop = (event: PopStateEvent) => {
    event.stopImmediatePropagation();
    if (restoring) { restoring = false; return; }
    if (confirmLeave()) {
      window.removeEventListener("popstate", pop, true);
      history.back(); // Skip the duplicate editor entry.
    } else {
      restoring = true;
      history.forward();
    }
  };
  window.addEventListener("popstate", pop, true);
  return () => {
    window.removeEventListener("popstate", pop, true);
    window.removeEventListener("beforeunload", unload);
  };
}
