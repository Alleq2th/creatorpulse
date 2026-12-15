/* Beta application form. Options come from /api/beta/options so the page and
   the server always agree; the fallback below only covers a slow first load. */
(function () {
  "use strict";
  var B = window.CPBeta, esc = B.esc;
  var OPTIONS = {
    niches: ["News", "Sports", "Finance", "Business", "Technology", "AI", "Education", "Health", "Entertainment", "Politics", "Science", "Gaming", "History", "Other"],
    contentTypes: ["Short-form video", "Long-form video", "Carousels and images", "Live streams", "Podcasts", "A mix of formats"],
    postingFrequencies: ["Several times a day", "Daily", "A few times a week", "Weekly", "A few times a month"],
  };
  var form = { fullName: "", email: "", country: "", tiktokUsername: "", otherSocial: "", niche: "", nicheOther: "", contentType: "", postingFrequency: "", motivation: "", website: "" };
  var st = { errors: {}, error: "", busy: false, done: null };
  var root = document.getElementById("app");

  function field(name, label, input, opt) {
    var err = st.errors[name];
    return '<div class="bt-field' + (err ? " has-err" : "") + '"><label for="f-' + name + '">' + label + (opt ? ' <span class="opt">(optional)</span>' : "") + "</label>" + input +
      (err ? '<div class="bt-ferr" id="e-' + name + '">' + esc(err) + "</div>" : "") + "</div>";
  }
  function text(name, ph, type, extra) {
    return '<input class="bt-input" id="f-' + name + '" name="' + name + '" type="' + (type || "text") + '" value="' + esc(form[name]) + '" placeholder="' + esc(ph) + '"' + (st.errors[name] ? ' aria-invalid="true" aria-describedby="e-' + name + '"' : "") + (extra || "") + ">";
  }
  function select(name, list, ph) {
    return '<select class="bt-select" id="f-' + name + '" name="' + name + '"' + (st.errors[name] ? ' aria-invalid="true"' : "") + '><option value="">' + esc(ph) + "</option>" +
      list.map(function (o) { return '<option' + (form[name] === o ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") + "</select>";
  }

  function render() {
    if (st.done) {
      root.innerHTML = '<div class="bt-done"><div class="bt-done-icon">' + B.CHECK + '</div><h2>Application received</h2>' +
        "<p>Thanks, " + esc(form.fullName.split(" ")[0]) + ". We'll review it and let you know at <b>" + esc(form.email) + "</b>. Once you're approved, just join with that email. Your 30 days start when you join, not before.</p>" +
        '<div class="bt-actions"><a class="bt-btn bt-btn-primary" href="../">Back to CreatorPulse</a><a class="bt-btn bt-btn-ghost" href="register.html">I'm already approved</a></div></div>';
      return;
    }
    var nicheChips = OPTIONS.niches.map(function (n) {
      return '<button type="button" class="bt-chip" data-niche="' + esc(n) + '" aria-pressed="' + (form.niche === n) + '">' + esc(n) + "</button>";
    }).join("");
    root.innerHTML =
      '<h2>Your application</h2><p class="bt-sub">All fields are required unless marked optional.</p>' +
      (st.error ? '<div class="bt-alert bt-alert-err" role="alert">' + esc(st.error) + "</div>" : "") +
      '<form id="apply" novalidate>' +
      '<div class="bt-section">About you</div>' +
      field("fullName", "Full name", text("fullName", "Your full name", "text", ' autocomplete="name" maxlength="120"')) +
      '<div class="bt-grid">' +
      field("email", "Email", text("email", "you@domain.com", "email", ' autocomplete="email" maxlength="254"')) +
      field("country", "Country", text("country", "Where you're based", "text", ' autocomplete="country-name" maxlength="80"')) +
      "</div>" +
      '<div class="bt-section">Your channels</div>' +
      '<div class="bt-grid">' +
      field("tiktokUsername", "TikTok username", text("tiktokUsername", "@yourname", "text", ' autocapitalize="off" maxlength="31"')) +
      field("otherSocial", "Other social username", text("otherSocial", "e.g. Instagram @yourname", "text", ' maxlength="120"'), true) +
      "</div>" +
      '<div class="bt-section">Your content</div>' +
      '<div class="bt-field' + (st.errors.niche ? " has-err" : "") + '"><label id="l-niche">Main content niche</label><div class="bt-chips" role="group" aria-labelledby="l-niche">' + nicheChips + "</div>" +
      (st.errors.niche ? '<div class="bt-ferr">' + esc(st.errors.niche) + "</div>" : "") + "</div>" +
      (form.niche === "Other" ? field("nicheOther", "Your niche", text("nicheOther", "What do you make content about?", "text", ' maxlength="60"')) : "") +
      '<div class="bt-grid">' +
      field("contentType", "Content type", select("contentType", OPTIONS.contentTypes, "Choose one")) +
      field("postingFrequency", "Posting frequency", select("postingFrequency", OPTIONS.postingFrequencies, "Choose one")) +
      "</div>" +
      field("motivation", "Why do you want to join?", '<textarea class="bt-textarea" id="f-motivation" name="motivation" maxlength="2000" placeholder="What you hope CreatorPulse helps you with, and what you\'d test first.">' + esc(form.motivation) + "</textarea>") +
      // Hidden from people; bots tend to fill it.
      '<div style="position:absolute;left:-9999px" aria-hidden="true"><label>Website <input name="website" tabindex="-1" autocomplete="off" value="' + esc(form.website) + '"></label></div>' +
      '<button class="bt-btn bt-btn-primary" type="submit"' + (st.busy ? " disabled" : "") + ">" + (st.busy ? '<span class="bt-sp"></span> Sending…' : "Submit application") + "</button>" +
      "</form>";
  }

  root.addEventListener("input", function (e) {
    var n = e.target.name;
    if (n && n in form) {
      form[n] = e.target.value;
      if (st.errors[n]) { delete st.errors[n]; var f = e.target.closest(".bt-field"); if (f) { f.classList.remove("has-err"); var m = f.querySelector(".bt-ferr"); if (m) m.remove(); } }
    }
  });
  root.addEventListener("change", function (e) { var n = e.target.name; if (n && n in form) form[n] = e.target.value; });
  root.addEventListener("click", function (e) {
    var chip = e.target.closest("[data-niche]");
    if (!chip) return;
    form.niche = chip.getAttribute("data-niche");
    delete st.errors.niche;
    render();
    var focusEl = form.niche === "Other" ? document.getElementById("f-nicheOther") : root.querySelector('[data-niche="' + form.niche + '"]');
    if (focusEl) focusEl.focus();
  });

  function localCheck() {
    var e = {};
    if (form.fullName.trim().length < 2) e.fullName = "Enter your full name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(form.email.trim())) e.email = "Enter a valid email address.";
    if (form.country.trim().length < 2) e.country = "Enter your country.";
    if (!/^[A-Za-z0-9._]{2,30}$/.test(form.tiktokUsername.trim().replace(/^@+/, ""))) e.tiktokUsername = "Enter your TikTok username (letters, numbers, dots and underscores).";
    if (!form.niche) e.niche = "Choose your main niche.";
    if (form.niche === "Other" && !form.nicheOther.trim()) e.nicheOther = "Tell us your niche.";
    if (!form.contentType) e.contentType = "Choose the content you make.";
    if (!form.postingFrequency) e.postingFrequency = "Choose how often you post.";
    if (form.motivation.trim().length < 20) e.motivation = "Tell us a little more (at least 20 characters).";
    return e;
  }
  function focusFirstError() {
    var first = root.querySelector(".has-err input, .has-err select, .has-err textarea, .has-err .bt-chip");
    if (first) first.focus();
  }

  root.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (st.busy) return;
    st.error = "";
    st.errors = localCheck();
    if (Object.keys(st.errors).length) { render(); focusFirstError(); return; }
    st.busy = true; render();
    var r = await B.call("/api/beta/apply", { method: "POST", body: form });
    st.busy = false;
    if (r.ok) { st.done = r.data.application || true; render(); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    st.errors = r.data.fields || {};
    st.error = r.data.error || "Couldn't send your application. Please try again.";
    render();
    if (Object.keys(st.errors).length) focusFirstError();
  });

  render();
  B.call("/api/beta/options").then(function (r) {
    if (!r.ok || !r.data.niches) return;
    var next = { niches: r.data.niches, contentTypes: r.data.contentTypes, postingFrequencies: r.data.postingFrequencies };
    if (JSON.stringify(next) === JSON.stringify(OPTIONS)) return; // usual case: nothing to redraw
    OPTIONS = next;
    if (!st.done && !st.busy) render();
  });
})();
