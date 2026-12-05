/* CreatorPulse — Plus AI · ui.js
 * Full-screen, ChatGPT-style Plus AI: a slim top bar, one centred
 * conversation column, a single pill input bar, and a side menu that lists
 * every saved chat on its own row (grouped Today / Yesterday / Previous 7
 * days / Older).
 *
 * Repaint goes through window.render() when it is available so Plus AI stays
 * inside the app's single render pipeline; otherwise it re-renders only the
 * floating-coach host. Either way it is wrapped in try/catch — a repaint must
 * never be able to blank the app or leave a backdrop (.sheet-overlay)
 * swallowing taps.
 */
(function () {
  "use strict";
  var PA = (window.CPPlusAI = window.CPPlusAI || {});
  var ui = (PA.ui = {});

  // core.js declares `const S` at top level. In a classic script that makes S a
  // GLOBAL LEXICAL binding: reachable as a bare name from any later script, but
  // NOT as window.S. Resolve it either way so this never silently no-ops.
  function st() { return (typeof S !== "undefined" ? S : null) || window.S || null; }
  function S_(s) { s = s || st(); if (s && !s.pulseAi) s.pulseAi = PA.blankState(); return s; }
  function esc(t) { return PA.esc(t); }
  function sparkle() { try { return (window.I && window.I.sparkle) || "✦"; } catch (e) { return "✦"; } }
  function q(t) { return String(t == null ? "" : t).replace(/['\\]/g, ""); }

  // Small inline icons (stroke = currentColor) so the bar never depends on emoji.
  var ICON = {
    menu: '<svg viewBox="0 0 24 24" class="pa-ico"><path d="M4 8h16M4 16h10"/></svg>',
    pencil: '<svg viewBox="0 0 24 24" class="pa-ico"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M14 6l4 4"/></svg>',
    close: '<svg viewBox="0 0 24 24" class="pa-ico"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" class="pa-ico pa-ico-sm"><path d="M7 10l5 5 5-5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" class="pa-ico"><path d="M12 5v14M5 12h14"/></svg>',
    send: '<svg viewBox="0 0 24 24" class="pa-ico"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
    copy: '<svg viewBox="0 0 24 24" class="pa-ico pa-ico-sm"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/></svg>',
    save: '<svg viewBox="0 0 24 24" class="pa-ico pa-ico-sm"><path d="M6 4h12v16l-6-4-6 4z"/></svg>',
    film: '<svg viewBox="0 0 24 24" class="pa-ico pa-ico-sm"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10l5-3v10l-5-3"/></svg>',
    search: '<svg viewBox="0 0 24 24" class="pa-ico pa-ico-sm"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg>',
    brain: '<svg viewBox="0 0 24 24" class="pa-ico"><path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a3 3 0 0 0-3-1z"/><path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/></svg>',
    trash: '<svg viewBox="0 0 24 24" class="pa-ico pa-ico-sm"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/></svg>',
    check: '<svg viewBox="0 0 24 24" class="pa-ico pa-ico-sm"><path d="M5 12l5 5 9-10"/></svg>'
  };
  ui.ICON = ICON;

  // A single choke point for every whole-app repaint.
  ui.repaint = function () {
    try {
      if (typeof window.render === "function") { window.render(); return; }
      var host = document.getElementById("plus-ai-host");
      if (host) host.innerHTML = ui.floatingCoach();
    } catch (e) {
      try { console.warn("Plus AI repaint fallback:", e && e.message); } catch (_) {}
      // Last resort: make sure no backdrop can swallow taps.
      try {
        var ov = document.querySelector(".sheet-overlay");
        if (ov && ov.parentNode) ov.parentNode.removeChild(ov);
      } catch (_) {}
    }
  };

  ui.scrollToBottom = function () {
    setTimeout(function () {
      try { var l = document.getElementById("pulse-chat-messages"); if (l) l.scrollTop = l.scrollHeight; } catch (e) {}
    }, 60);
  };

  ui.close = function () {
    var s = S_();
    s.pulseAi.open = false;
    s.pulseAi.showMemory = false;
    s.pulseAi.showThreads = false;
    s.pulseAi.showPlatformMenu = false;
    s.coachOpen = false;
    ui.repaint();
  };

  // Thread titles used to be stored with a trailing "..."; CSS truncates now.
  function cleanTitle(t) {
    var x = String((t && t.title) || "").replace(/\.\.\.$|…$/, "").trim();
    if (!x || x === "Creative Session" || x === "New Conversation") return "New chat";
    return x;
  }
  ui.cleanTitle = cleanTitle;

  // Groups chats by last activity, like ChatGPT's history list.
  function groupLabel(ts, now) {
    if (!ts) return "Today";
    var d = new Date(ts); var n = new Date(now || Date.now());
    var startToday = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    var day = 86400000;
    if (d.getTime() >= startToday) return "Today";
    if (d.getTime() >= startToday - day) return "Yesterday";
    if (d.getTime() >= startToday - 7 * day) return "Previous 7 days";
    if (d.getTime() >= startToday - 30 * day) return "Previous 30 days";
    return "Older";
  }
  ui.groupLabel = groupLabel;

  ui.groupThreads = function (threads, now) {
    var order = ["Today", "Yesterday", "Previous 7 days", "Previous 30 days", "Older"];
    var buckets = {};
    (threads || []).slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); })
      .forEach(function (t) {
        var g = groupLabel(t.updatedAt || t.createdAt, now);
        (buckets[g] = buckets[g] || []).push(t);
      });
    return order.filter(function (g) { return buckets[g] && buckets[g].length; })
      .map(function (g) { return { label: g, threads: buckets[g] }; });
  };

  // ── Side menu: separate saved chats ─────────────────────────────────────
  ui.threadsDrawer = function (s) {
    s = S_(s);
    var P = s.pulseAi;
    var threads = (P.threads || []).filter(function (t) {
      // Hide empty chats except the one that is open right now.
      return (t.messages && t.messages.length) || t.id === P.activeThreadId;
    });
    var activeId = P.activeThreadId;
    var memCount = ((P.memory && P.memory.characterTraits && P.memory.characterTraits.length) || 0) +
                   ((P.memory && P.memory.likes && P.memory.likes.length) || 0) +
                   ((P.memory && P.memory.customRules && P.memory.customRules.length) || 0);
    var name = (s.user && (s.user.name || s.user.handle)) || "Creator";
    var initial = String(name).trim().charAt(0).toUpperCase() || "C";

    var groups = ui.groupThreads(threads).map(function (g) {
      return '<div class="pa-side-group">' +
        '<div class="pa-side-label">' + esc(g.label) + '</div>' +
        g.threads.map(function (t) {
          var title = cleanTitle(t);
          var isActive = t.id === activeId;
          return '<div class="pa-side-item' + (isActive ? " is-active" : "") + '" data-title="' + esc(title.toLowerCase()) + '" ' +
              'onclick="switchPulseAiThread(\'' + q(t.id) + '\')" role="button" tabindex="0">' +
            '<span class="pa-side-item-title">' + esc(title) + '</span>' +
            '<button class="pa-side-del" onclick="deletePulseAiThread(\'' + q(t.id) + '\', event)" aria-label="Delete chat" title="Delete chat">' + ICON.trash + '</button>' +
          '</div>';
        }).join("") +
      '</div>';
    }).join("");

    return '<div class="pa-side-scrim" onclick="togglePulseAiThreads(event)"></div>' +
      '<aside class="pa-side" aria-label="Chats">' +
        '<div class="pa-side-search">' + ICON.search +
          '<input id="pa-chat-search" type="search" placeholder="Search chats" autocomplete="off" oninput="plusAiFilterChats(this.value)">' +
        '</div>' +
        '<button class="pa-side-row" onclick="newPulseAiThread()">' + ICON.pencil + '<span>New chat</span></button>' +
        '<button class="pa-side-row" onclick="togglePulseAiMemory(event)">' + ICON.brain + '<span>Memory</span>' +
          (memCount ? '<span class="pa-side-count">' + memCount + '</span>' : "") + '</button>' +
        '<div class="pa-side-list" id="pa-side-list">' +
          (groups || '<div class="pa-side-empty">Your chats will show up here.</div>') +
          '<div class="pa-side-empty pa-side-nomatch" style="display:none">No chats match.</div>' +
        '</div>' +
        '<div class="pa-side-foot">' +
          '<span class="pa-avatar">' + esc(initial) + '</span>' +
          '<span class="pa-side-name">' + esc(name) + '</span>' +
        '</div>' +
      '</aside>';
  };

  // Search filters rows in place, so typing never repaints the app (and
  // never drops keyboard focus).
  ui.filterChats = function (value) {
    try {
      var v = String(value || "").toLowerCase().trim();
      var list = document.getElementById("pa-side-list");
      if (!list) return;
      var any = false;
      var groups = list.querySelectorAll(".pa-side-group");
      for (var g = 0; g < groups.length; g++) {
        var items = groups[g].querySelectorAll(".pa-side-item");
        var shown = 0;
        for (var i = 0; i < items.length; i++) {
          var hit = !v || (items[i].getAttribute("data-title") || "").indexOf(v) !== -1;
          items[i].style.display = hit ? "" : "none";
          if (hit) shown++;
        }
        groups[g].style.display = shown ? "" : "none";
        if (shown) any = true;
      }
      var nm = list.querySelector(".pa-side-nomatch");
      if (nm) nm.style.display = (v && !any) ? "" : "none";
    } catch (e) {}
  };

  // ── Memory panel ────────────────────────────────────────────────────────
  ui.memoryDrawer = function (s) {
    s = S_(s);
    var mem = (s.pulseAi && s.pulseAi.memory) || {
      characterTraits: ["Direct, punchy, and high-energy", "Debate-driven and opinionated", "Action-oriented creator"],
      likes: ["Controversial text overlays (3-7 words) at 2s mark", "Fast 20-30s camera-ready TikTok scripts", "WWE & sports debates (John Cena, Roman Reigns, NBA, LeBron)"],
      dislikes: ["Open-ended questions ('What is the play?')", "Generic motivational filler", "Raw ASCII tables and markdown pipes"],
      keyTopics: ["WWE Wrestling", "NBA & LeBron", "NFL & Mahomes", "ESPN Sports News"],
      customRules: ["Never ask open-ended questions — always give clear options", "Keep scripts punchy with 2-second visual cues"]
    };
    var tags = function (arr, cls, prefix) {
      return (arr || []).map(function (x) { return '<span class="pa-mem-tag ' + cls + '">' + (prefix || "") + esc(x) + '</span>'; }).join("");
    };
    return '<div class="pa-mem-drawer">' +
      '<div class="pa-mem-header">' +
        '<div class="pa-mem-title">Memory</div>' +
        '<button class="pa-mem-close" onclick="togglePulseAiMemory(event)" aria-label="Close memory">×</button>' +
      '</div>' +
      '<p class="pa-mem-desc">What Plus AI remembers about your voice, topics and preferences.</p>' +
      '<div class="pa-mem-sec"><div class="pa-mem-sec-title">Character traits</div><div class="pa-mem-tags">' + tags(mem.characterTraits, "pa-mem-tag-trait") + '</div></div>' +
      '<div class="pa-mem-sec"><div class="pa-mem-sec-title">Likes</div><div class="pa-mem-tags">' + tags(mem.likes, "pa-mem-tag-like", "✓ ") + '</div></div>' +
      '<div class="pa-mem-sec"><div class="pa-mem-sec-title">Avoids</div><div class="pa-mem-tags">' + tags(mem.dislikes, "pa-mem-tag-dislike", "✕ ") + '</div></div>' +
      '<div class="pa-mem-sec"><div class="pa-mem-sec-title">Topics</div><div class="pa-mem-tags">' + tags(mem.keyTopics, "pa-mem-tag-topic", "# ") + '</div></div>' +
      '<div class="pa-mem-sec"><div class="pa-mem-sec-title">Your rules</div><div class="pa-mem-tags">' + tags(mem.customRules, "pa-mem-tag-rule") + '</div></div>' +
      '<div class="pa-mem-add-row">' +
        '<input id="pa-custom-rule-input" class="pa-mem-input" placeholder="Add a rule, e.g. Always suggest WWE angles" onkeydown="if(event.key===\'Enter\'){addPulseAiCustomRule();}">' +
        '<button class="pa-mem-btn" onclick="addPulseAiCustomRule()">Add</button>' +
      '</div>' +
      '<div class="pa-mem-footer"><button class="pa-mem-reset-btn" onclick="resetPulseAiMemory()">Reset memory</button></div>' +
    '</div>';
  };

  // ── Empty chat: what ChatGPT shows before the first message ─────────────
  function emptyState(P) {
    var niche = P.niche || "your niche";
    var ACTIONS = (PA.cards && PA.cards.PULSE_AI_ACTIONS) || [];
    var pick = ["develop", "script", "espn"];
    var chips = ACTIONS.filter(function (a) { return pick.indexOf(a.id) !== -1; }).map(function (a) {
      return '<button class="pa-suggest" onclick="sendPulseAiMessage(\'' + q(a.prompt) + '\', \'' + q(a.action) + '\')">' +
        esc(String(a.label).replace(/^[^A-Za-z]+/, "")) + '</button>';
    }).join("");
    var fmt = P.platform === "instagram" ? "instagram" : "tiktok";
    return '<div class="pa-empty">' +
      '<div class="pa-empty-mark">' + sparkle() + '</div>' +
      '<h2 class="pa-empty-title">What do you want to create?</h2>' +
      '<div class="pa-suggest-grid">' +
        '<button class="pa-suggest" onclick="generatePulseStatCard(\'' + q(niche === "your niche" ? "Trending Topic" : niche) + '\', \'' + fmt + '\')">Make a stat card</button>' +
        chips +
      '</div>' +
    '</div>';
  }

  // ── One message row ─────────────────────────────────────────────────────
  function messageRow(m, isLast, loading) {
    if (m.role === "user") {
      return '<div class="pa-msg pa-msg-user"><div class="pa-bubble pa-bubble-user">' +
        esc(m.content).replace(/\n/g, "<br>") + '</div></div>';
    }
    var isScript = PA.safe(function () { return PA.cards.detectScript(m.content); }, false);
    var statCardHtml = m.statCard ? PA.safe(function () { return PA.cards.renderStatCard(m.statCard, m.id); }, "") : "";
    var body = PA.safe(function () { return PA.cards.renderMsgContent(m.content, m.id, m.action); }, esc(m.content || ""));
    var followups = (isLast && !loading) ? PA.safe(function () { return PA.cards.getFollowupChips(m.content, m.action); }, []) : [];
    var followupsHtml = followups.length ? '<div class="pa-followups"><div class="pa-follow-chips">' +
      followups.map(function (f) {
        return '<button class="pa-follow-chip" onclick="sendPulseAiMessage(\'' + q(f.prompt) + '\', \'' + q(f.action) + '\')">' + esc(String(f.label).replace(/^[^A-Za-z0-9]+/, "")) + '</button>';
      }).join("") + '</div></div>' : "";
    return '<div class="pa-msg pa-msg-ai">' +
      '<div class="pa-bubble pa-bubble-ai">' + body + '</div>' + statCardHtml +
      '<div class="pa-msg-actions">' +
        '<button class="pa-act" onclick="copyPulseAiMessage(\'' + q(m.id) + '\')" aria-label="Copy" title="Copy">' + ICON.copy + '</button>' +
        '<button class="pa-act" onclick="pulseAiSaveScript(\'' + q(m.id) + '\')" aria-label="Save" title="Save to calendar">' + ICON.save + '</button>' +
        (isScript ? '<button class="pa-act pa-act-primary" onclick="pulseAiShootScript(\'' + q(m.id) + '\')">' + ICON.film + '<span>Shoot in Studio</span></button>' : "") +
      '</div>' + followupsHtml +
    '</div>';
  }

  // ── The full-screen Plus AI ─────────────────────────────────────────────
  ui.floatingCoach = function () {
    var s = st();
    if (!s || s.mode !== "app") return "";
    s = S_(s);
    var P = s.pulseAi;
    var open = !!P.open;
    var hasMessages = P.messages && P.messages.length > 0;
    var fab = '<button id="fab-coach" class="fab-coach" onclick="openPulseAi()" aria-label="Pulse AI">' + sparkle() + '<span>Pulse AI</span></button>';
    if (!open) return fab;

    // Each message row goes through PA.safe so one malformed message cannot
    // abort the whole-page innerHTML assignment.
    var main;
    if (P.showMemory) {
      main = PA.safe(function () { return ui.memoryDrawer(s); }, "");
    } else if (hasMessages) {
      var n = P.messages.length;
      main = P.messages.map(function (m, i) {
        return PA.safe(function () { return messageRow(m, i === n - 1, P.loading); }, "");
      }).join("");
    } else {
      main = emptyState(P);
    }

    var platform = P.platform === "instagram" ? "instagram" : "tiktok";
    var platLabel = platform === "instagram" ? "Instagram" : "TikTok";
    var platformMenu = P.showPlatformMenu
      ? '<div class="pa-menu-scrim" onclick="plusAiTogglePlatformMenu(event)"></div>' +
        '<div class="pa-menu" role="menu">' +
          '<div class="pa-menu-label">Creating for</div>' +
          ["tiktok", "instagram"].map(function (p) {
            var on = p === platform;
            return '<button class="pa-menu-item' + (on ? " is-on" : "") + '" role="menuitemradio" aria-checked="' + on + '" onclick="plusAiSetPlatform(\'' + p + '\')">' +
              '<span>' + (p === "instagram" ? "Instagram" : "TikTok") + '</span>' + (on ? ICON.check : "") + '</button>';
          }).join("") +
        '</div>'
      : "";

    var attachHtml = P.attachment
      ? '<div class="pa-attach-chip"><img src="' + esc(P.attachment.dataUrl) + '" alt="attachment"/>' +
        '<span>' + esc(P.attachment.name || "photo") + '</span>' +
        '<button onclick="clearPulseAiPhoto()" aria-label="Remove photo">×</button></div>'
      : "";

    var canSend = !P.loading;

    return fab +
      '<div class="sheet-overlay open pa-overlay">' +
        '<div class="sheet pulse-ai-sheet pa-full" role="dialog" aria-label="Plus AI" onclick="event.stopPropagation()">' +
          '<header class="pa-top">' +
            '<button class="pa-round" onclick="togglePulseAiThreads(event)" aria-label="Open chats">' + ICON.menu + '</button>' +
            '<button class="pa-title-btn" onclick="plusAiTogglePlatformMenu(event)" aria-haspopup="menu">' +
              '<span class="pa-title-mark">' + sparkle() + '</span>' +
              '<span class="pa-title-text">Plus AI</span>' +
              '<span class="pa-title-sub">' + platLabel + '</span>' + ICON.chevron +
            '</button>' +
            '<div class="pa-top-right">' +
              '<button class="pa-round" onclick="newPulseAiThread()" aria-label="New chat" title="New chat">' + ICON.pencil + '</button>' +
              '<button class="pa-round" onclick="closePulseAi()" aria-label="Close Plus AI" title="Close">' + ICON.close + '</button>' +
            '</div>' +
            platformMenu +
          '</header>' +
          '<div class="pa-chat' + (hasMessages || P.showMemory ? "" : " is-empty") + '" id="pulse-chat-messages">' +
            '<div class="pa-col">' +
              main +
              (P.loading && !P.showMemory ? '<div class="pa-msg pa-msg-ai"><div class="pa-typing"><span></span><span></span><span></span></div></div>' : "") +
              ((s.errors && s.errors.pulseAi && !P.showMemory) ? PA.safe(function () { return window.errCard(s.errors.pulseAi, "plusAiRetryLast()", "pulseAi"); }, "") : "") +
            '</div>' +
          '</div>' +
          '<div class="pa-composer-wrap">' +
            attachHtml +
            '<div class="pa-composer">' +
              '<label class="pa-attach-btn" title="Attach a photo" aria-label="Attach a photo">' + ICON.plus +
                '<input type="file" accept="image/*" style="display:none" onchange="plusAiAttachPhoto(this)">' +
              '</label>' +
              '<textarea id="pulse-input" class="pa-input" rows="1" placeholder="Ask Plus AI" enterkeyhint="send" ' +
                'oninput="this.style.height=\'auto\';this.style.height=Math.min(this.scrollHeight,140)+\'px\';S.pulseAi.input=this.value" ' +
                'onkeydown="if(event.key===\'Enter\' && !event.shiftKey){event.preventDefault();sendPulseAiMessage();}">' + esc(P.input || "") + '</textarea>' +
              '<button class="pa-send" onclick="sendPulseAiMessage()" ' + (canSend ? "" : "disabled") + ' aria-label="Send">' + ICON.send + '</button>' +
            '</div>' +
          '</div>' +
          (P.showThreads ? PA.safe(function () { return ui.threadsDrawer(s); }, "") : "") +
        '</div>' +
      '</div>';
  };
})();
