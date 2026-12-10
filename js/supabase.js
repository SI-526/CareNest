// Creates the one Supabase client every page shares (window.CareNestSupabase).
// Loaded after the pinned supabase-js UMD build (window.supabase) and js/config.js.
(function () {
  const config = window.CareNestConfig;
  if (!window.supabase || !config) {
    window.CareNestSupabase = null;
    return;
  }
  // Every database request (PostgREST tables and RPCs) gives up after
  // REQUEST_TIMEOUT_MS, so one stalled request cannot hold a page, or a browser connection, for
  // ever (#116). It aborts with a plain abort(), whose AbortError postgrest-js does not retry.
  // The caller's own signal (.abortSignal(), js/family-data.js) still aborts it too.
  // Never timed here:
  //   /auth/v1/     aborting a token refresh the server already completed can rotate the refresh
  //                 token without this device getting the new one (signing the person out); the
  //                 sign-in check is bounded as a whole instead (js/auth.js guard()).
  //   /storage/v1/  photo uploads and downloads on slow connections.
  // Realtime uses a websocket, not fetch.
  const REQUEST_TIMEOUT_MS = 10000;
  function untimed(url) {
    return /\/(auth|storage)\/v1\//.test(url);
  }
  function timedFetch(input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || String(input);
    if (untimed(url)) return fetch(input, init);
    const controller = new AbortController();
    const callerSignal = init && init.signal;
    const onCallerAbort = () => controller.abort();
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    return fetch(input, Object.assign({}, init, { signal: controller.signal })).finally(() => {
      clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
    });
  }
  window.CareNestSupabase = window.supabase.createClient(
    config.supabaseUrl,
    config.supabasePublishableKey,
    {
      global: { fetch: timedFetch },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // Sign-in is Google ID token (or local dev password), never a redirect back with
        // tokens in the URL, so never read a session out of the address bar.
        detectSessionInUrl: false,
      },
    }
  );
})();
