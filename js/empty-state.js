// Empty states that don't flash (gallery.html, children.html). A list that re-renders on every
// realtime reload, tab return or filter click used to rebuild its empty state each time, so the
// chick <img> was destroyed and recreated and popped in again on a phone. These helpers wait for
// the first load and keep the empty state already on screen when a re-render would draw the same
// one. No DOM globals: tests/empty-state.test.mjs requires this file under Node.
(function (root) {
  // Which state the album's list shows, or null when it shows photos. "wait": the first load
  // hasn't finished, so nothing shows yet (never "No photos yet" before we know). st is the shift
  // state ({ loaded, loadError }); total counts the album's photos, shown those left after the
  // filter.
  function galleryEmptyKind(st, total, shown) {
    if (st && st.loadError) return "error";
    if (!st || !st.loaded) return "wait";
    if (!total) return "empty";
    if (!shown) return "filtered";
    return null;
  }

  // Is node the empty state drawn for key?
  function isShowing(node, key) {
    return Boolean(node && node.dataset && node.dataset.emptyKey === key);
  }

  // Puts the empty state for key in container. When it already shows exactly that empty state,
  // the node stays (update(node) refreshes its text); otherwise build() makes a new one that
  // replaces the container's children. Returns true when it built a new node.
  function show(container, key, build, update) {
    const current = container.childElementCount === 1 ? container.firstElementChild : null;
    if (isShowing(current, key)) {
      if (update) update(current);
      return false;
    }
    const node = build();
    node.dataset.emptyKey = key;
    container.replaceChildren(node);
    return true;
  }

  const api = { galleryEmptyKind, isShowing, show };
  if (root) root.CareNestEmptyState = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
