// onboarding.html: a signed-in person with no family space creates one and becomes its parent.
// create_household requires the at-your-own-risk acknowledgement (stored as
// households.risk_acknowledged_at) and makes the family's first child; its name and age are then saved
// on that child row. More children are added in Family info.
(function () {
  const auth = window.CareNestAuth;
  // Creating a family space is real-account work, so it ends this tab's ?demo=1 mode.
  auth.clearDemo();
  const form = document.getElementById("onboarding-form");
  const errorEl = document.getElementById("onboarding-error");
  const submit = document.getElementById("onboarding-submit");
  document.getElementById("risk-notice").innerHTML = auth.riskNoticeHtml();

  function showError(text) {
    errorEl.textContent = text;
    errorEl.hidden = !text;
  }

  let userId = null;

  (async () => {
    let ctx;
    try {
      ctx = await auth.loadContext();
    } catch (e) {
      auth.reveal();
      showError("We couldn't reach CareNest. Check your connection and reload the page.");
      submit.disabled = true;
      return;
    }
    if (!ctx) return auth.go("signin.html");
    // Already in a family space (as a parent or as a sitter): create_household would refuse.
    if (ctx.role) return auth.go(auth.homeFor(ctx));
    userId = ctx.user.id;
    document.getElementById("onboarding-email").textContent = ctx.email;
    auth.reveal();
  })();

  document.getElementById("onboarding-signout").addEventListener("click", async () => {
    const { error } = await auth.signOut();
    if (error) showError(auth.friendlyError(error));
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    showError("");
    const name = form.household_name.value.trim();
    const childName = form.first_child_name.value.trim();
    const childAge = form.first_child_age.value.trim();
    if (!name) {
      showError("Please give your family space a name.");
      form.household_name.focus();
      return;
    }
    if (!form.acknowledged.checked) {
      showError("Please read the notice and tick the box before creating your family space.");
      form.acknowledged.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = "Creating…";
    const { data: householdId, error } = await auth.client.rpc("create_household", {
      household_name: name,
      acknowledged: true,
    });
    if (error) {
      showError(auth.friendlyError(error));
      submit.disabled = false;
      submit.textContent = "Create family space";
      return;
    }
    if (userId) window.CareNestFamilies.remember(userId, householdId);
    if (childName || childAge) {
      // create_household made the family's first child (SI-45); name it. A call already under way
      // while the slice C migration deployed can have run the old body, which made no child: then
      // add it, so the name typed here is never silently dropped.
      const values = { name: childName, age_label: childAge };
      const named = await auth.client.from("children").update(values).eq("household_id", householdId).select("id");
      let childError = named.error;
      if (!childError && !(named.data && named.data.length)) {
        ({ error: childError } = await auth.client
          .from("children")
          .insert(Object.assign({ household_id: householdId, position: 0 }, values)));
      }
      if (childError) {
        // The family space exists; only the child's details didn't save. Don't strand them here.
        showError(
          "Your family space was created, but the child's name and age didn't save. You can continue."
        );
        submit.textContent = "Continue";
        submit.disabled = false;
        submit.type = "button"; // so Continue doesn't submit (and create) again
        submit.addEventListener("click", () => auth.go("parent.html"), { once: true });
        return;
      }
    }
    auth.go("people.html?welcome=1");
  });
})();
