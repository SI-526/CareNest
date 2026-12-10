// Photos on avatars: a child's optional photo (real families: the private `child-photos`
// bucket, see supabase/migrations/20261206000000_carenest_child_photos.sql) and, in the demo
// only, the stock photos js/data.js gives its people (assets/demo/CREDITS.md).
//
// Every renderer keeps drawing initials and adds attr(person) to the avatar element. A page-wide
// observer then downloads the photo (cached per path) and lays an <img alt=""> over the initials
// once it has loaded, so initials stay the fallback while loading, on error, and without a photo.
(function (root) {
  const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  // '<household uuid>/<child uuid>/<uuid>.jpg', as the database's CHECK requires.
  const STORAGE_PATH = new RegExp(`^(${UUID})/(${UUID})/${UUID}\\.jpg$`);
  // Demo sources only: a bundled demo asset, or a JPEG data URL from a demo edit (js/data.js).
  const DEMO_SRC = /^(assets\/demo\/[a-z0-9-]+\.jpg|data:image\/jpeg;base64,[A-Za-z0-9+/]+=*)$/;
  const BUCKET = "child-photos";
  const MAX_SIDE = 640;

  function isStoragePath(path, householdId, childId) {
    const match = STORAGE_PATH.exec(String(path || ""));
    if (!match) return false;
    if (householdId && match[1] !== householdId) return false;
    if (childId && match[2] !== childId) return false;
    return true;
  }

  // A fresh name per upload (never an overwrite), so a cached old photo is never shown as new.
  function newPath(householdId, childId, id) {
    const path = `${householdId}/${childId}/${id}.jpg`;
    if (!isStoragePath(path, householdId, childId)) throw new Error("That photo couldn't be saved. Reload the page and try again.");
    return path;
  }

  // The photo to show for a child or demo person: a Storage path (real families, photoPath) or a
  // demo source (photo). Anything else shows initials.
  function photoOf(person) {
    if (!person) return "";
    if (isStoragePath(person.photoPath)) return person.photoPath;
    if (DEMO_SRC.test(String(person.photo || ""))) return person.photo;
    return "";
  }

  function escAttr(value) {
    return String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  }

  // ` data-photo="..."` for the avatar element, or "" (initials only).
  function attr(person) {
    const src = photoOf(person);
    return src ? ` data-photo="${escAttr(src)}"` : "";
  }

  // A demo adult's photo by name ("Mary Ann Thomas"), from js/data.js; "" outside the demo.
  function demoSrc(name) {
    const demo = root.CareNestDemo;
    const src = demo && typeof demo.photoFor === "function" ? demo.photoFor(name) : "";
    return DEMO_SRC.test(String(src || "")) ? src : "";
  }

  function nameAttr(name) {
    return attr({ photo: demoSrc(name) });
  }

  // ---------------------------------------------------------------- display

  const cache = new Map();

  function resolveSrc(src) {
    if (!isStoragePath(src)) return Promise.resolve(src);
    if (!cache.has(src)) {
      const client = root.CareNestSupabase;
      const pending = client
        ? client.storage
            .from(BUCKET)
            .download(src)
            .then(({ data, error }) => {
              if (error || !data) throw error || new Error("No photo");
              // Always typed image/jpeg and drawn only in an <img>: the bucket checks the declared
              // type, not the bytes, so a file that is not a JPEG just fails to draw.
              return URL.createObjectURL(new Blob([data], { type: "image/jpeg" }));
            })
        : Promise.reject(new Error("Not signed in"));
      pending.catch(() => cache.delete(src));
      cache.set(src, pending);
    }
    return cache.get(src);
  }

  function show(el, url) {
    let img = el.querySelector(":scope > img.avatar-photo");
    if (!img) {
      img = document.createElement("img");
      img.className = "avatar-photo";
      img.alt = "";
      img.decoding = "async";
      el.appendChild(img);
    }
    img.onload = () => el.classList.add("has-photo");
    img.onerror = () => {
      img.remove();
      el.classList.remove("has-photo");
    };
    img.src = url;
  }

  function hydrate(el) {
    const src = el.getAttribute("data-photo");
    if (!src || el.getAttribute("data-photo-shown") === src) return;
    el.setAttribute("data-photo-shown", src);
    resolveSrc(src)
      .then((url) => {
        if (el.getAttribute("data-photo") === src) show(el, url);
      })
      .catch(() => {
        /* initials stay */
      });
  }

  function hydrateAll(scope) {
    if (scope.matches && scope.matches("[data-photo]")) hydrate(scope);
    if (scope.querySelectorAll) scope.querySelectorAll("[data-photo]").forEach(hydrate);
  }

  if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver((records) => {
      records.forEach((record) => {
        if (record.type === "attributes") hydrate(record.target);
        else record.addedNodes.forEach((node) => node.nodeType === 1 && hydrateAll(node));
      });
    });
    const start = () => {
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-photo"] });
      hydrateAll(document.body);
    };
    if (document.body) start();
    else document.addEventListener("DOMContentLoaded", start);
  }

  // ---------------------------------------------------------------- parent editing

  function downscale(file) {
    const store = root.CareNestStore;
    if (!store || !store.downscaleImageBlob) return Promise.reject(new Error("Photos can't be added on this page."));
    return store.downscaleImageBlob(file, MAX_SIDE, 0.82);
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("That photo couldn't be prepared. Try another."));
      reader.readAsDataURL(blob);
    });
  }

  // Applies the photo choice from the child form. change: undefined (unchanged), "remove", or a
  // File. Real families: upload under a new name, then point the row at it (removing the upload
  // if that fails); replace and remove update the row first, then delete the old object and any
  // other stale object in the child's folder, best effort (removeStale). The demo keeps a data
  // URL in this tab's copy (js/data.js), lost on reload.
  async function save({ client, demo, householdId, child, change }) {
    if (change === undefined) return;
    const rowUpdate = async (values) => {
      const { data, error } = await client.from("children").update(values).eq("id", child.id).select("id");
      if (error) throw error;
      if (!data || !(Array.isArray(data) ? data.length : data.id)) {
        throw Object.assign(new Error("The photo couldn't be saved. Reload the page and try again."), { friendly: true });
      }
    };
    if (demo) {
      await rowUpdate({ photo: change === "remove" ? null : await blobToDataUrl(await downscale(change)) });
      return;
    }
    const oldPath = isStoragePath(child.photoPath) ? child.photoPath : null;
    let keepPath = null;
    if (change === "remove") {
      await rowUpdate({ photo_path: null });
    } else {
      const blob = await downscale(change);
      const path = newPath(householdId, child.id, root.crypto.randomUUID());
      const { error } = await client.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      try {
        await rowUpdate({ photo_path: path });
      } catch (err) {
        client.storage.from(BUCKET).remove([path]).catch(() => {});
        throw err;
      }
      keepPath = path;
    }
    await removeStale(client, householdId, child.id, keepPath, oldPath);
  }

  // Another parent's upload stays alone this long: it is in Storage, but their save has not
  // pointed the row at it yet. The hourly server sweep (child_photo_orphans) takes it later if
  // it was never used.
  const IN_FLIGHT_MS = 10 * 60 * 1000;

  // Pure: which objects of a child's folder listing to delete after a save. Everything but
  // keepPath (the row's new photo, or null after remove), except objects created in the last 10
  // minutes or with no readable created_at; the explicit oldPath always goes. Only well-formed
  // paths of that folder.
  function staleObjects(files, folder, keepPath, oldPath, nowMs) {
    const out = new Set();
    if (oldPath && oldPath !== keepPath && isStoragePath(oldPath)) out.add(oldPath);
    for (const file of files || []) {
      if (!file || typeof file.name !== "string") continue;
      const path = `${folder}/${file.name}`;
      if (path === keepPath || !isStoragePath(path)) continue;
      const created = Date.parse(file.created_at);
      if (!Number.isFinite(created) || nowMs - created < IN_FLIGHT_MS) continue;
      out.add(path);
    }
    return [...out];
  }

  // After the row points at keepPath: list the child's folder and delete every stale object
  // (staleObjects), so a leftover from an earlier failed delete goes too. Best effort, never
  // throws; if listing fails, the old path is still removed. Whatever is left (a failed delete)
  // the hourly server sweep removes, and until then only parents can read it.
  async function removeStale(client, householdId, childId, keepPath, oldPath) {
    const folder = `${householdId}/${childId}`;
    // Read the clock before listing: a tab frozen during list() must not make another parent's
    // in-flight upload look old.
    let nowMs = Date.now();
    let files = [];
    try {
      const { data } = await client.storage.from(BUCKET).list(folder, { limit: 100 });
      files = data || [];
    } catch (e) {
      /* best effort: the old path is still removed */
    }
    nowMs = capByKeepFile(files, folder, keepPath, nowMs);
    await removeObjects(client, staleObjects(files, folder, keepPath, oldPath, nowMs));
  }

  // Pure: the keep file was just uploaded, so its server created_at is close to server time. If
  // the listing has it with a readable created_at, use at most that plus a minute, so a device
  // clock running fast cannot make another parent's in-flight upload look old.
  function capByKeepFile(files, folder, keepPath, nowMs) {
    if (!keepPath) return nowMs;
    for (const file of files || []) {
      if (!file || `${folder}/${file.name}` !== keepPath) continue;
      const created = Date.parse(file.created_at);
      if (Number.isFinite(created)) return Math.min(nowMs, created + 60 * 1000);
    }
    return nowMs;
  }

  // Best effort, never throws. A leftover object no row points at is readable only by the
  // family's parents while its child exists, nothing shows it, and the hourly server sweep
  // deletes it (child_photo_orphans); account deletion also lists and deletes it
  // (child_photos_to_delete).
  async function removeObjects(client, paths) {
    const list = (paths || []).filter((p) => isStoragePath(p));
    if (!list.length) return;
    try {
      await client.storage.from(BUCKET).remove(list);
    } catch (e) {
      /* best effort */
    }
  }

  // Every object in a child's folder ('<household>/<child>/'), plus the row's own path. Called
  // before the child row is deleted, while the parent can still list the folder, so older photos
  // left by failed replace deletes go too. Best effort, never throws. Returns how many objects it
  // asked Storage to remove, so the caller can say the photo is gone if the row delete then fails.
  async function removeChildFolder(client, householdId, child) {
    const paths = new Set(isStoragePath(child.photoPath) ? [child.photoPath] : []);
    try {
      const folder = `${householdId}/${child.id}`;
      const { data } = await client.storage.from(BUCKET).list(folder, { limit: 100 });
      for (const file of data || []) paths.add(`${folder}/${file.name}`);
    } catch (e) {
      /* best effort: the row's own path is still removed */
    }
    await removeObjects(client, [...paths]);
    return paths.size;
  }

  const api = {
    BUCKET,
    isStoragePath,
    newPath,
    photoOf,
    attr,
    demoSrc,
    nameAttr,
    hydrateAll,
    show,
    save,
    staleObjects,
    capByKeepFile,
    removeObjects,
    removeChildFolder,
  };
  root.CareNestChildPhoto = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
