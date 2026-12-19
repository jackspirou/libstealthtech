// ============================================================================
// StealthTech Remote -- Card Layout
// Card collapse, card order (drag and drop), and layout reset.
// Loads after shared.js.
// ============================================================================

(function () {
  "use strict";

  var ST = window.StealthTech;
  var storage = ST.storage;
  var $ = ST.$;
  var $$ = ST.$$;
  var trackEvent = ST.trackEvent;

  // ---------- Card Collapse ----------

  var COLLAPSED_KEY = "stealthtech-card-collapsed";

  var collapsedState;
  // False after the browser refused a write. The storage then does not agree
  // with `collapsedState`, so the next call writes also an equal value.
  var collapseStored = true;

  // The stored state is an object. A stored value of another shape gives
  // the default state.
  function loadCollapsed() {
    var state = null;
    try {
      state = JSON.parse(storage.get(COLLAPSED_KEY));
    } catch (e) {
      // The default state
    }
    collapsedState = state && typeof state === "object" && !Array.isArray(state) ? state : {};
    collapseStored = true;
  }
  loadCollapsed();

  // Another tab changed the collapsed cards, or cleared the storage (no
  // key): read the memory copy again
  window.addEventListener("storage", function (event) {
    if (event.key !== null && event.key !== COLLAPSED_KEY) return;
    loadCollapsed();
  });

  function setCardCollapsed(card, collapsed, animate) {
    var body = card.querySelector(".card-body");
    var header = card.querySelector(".card-header");
    if (!body || !header) return;

    if (collapsed) {
      if (animate) {
        body.style.maxHeight = body.scrollHeight + "px";
        // Force reflow so the browser registers the start value
        body.offsetHeight; // eslint-disable-line no-unused-expressions
        body.style.maxHeight = "0";
      }
      card.classList.add("collapsed");
      body.inert = true;
      header.setAttribute("aria-expanded", "false");
    } else {
      card.classList.remove("collapsed");
      body.inert = false;
      header.setAttribute("aria-expanded", "true");
      ST.showStaleLog(card);
      if (animate) {
        body.style.maxHeight = body.scrollHeight + "px";
        var onEnd = function () {
          body.removeEventListener("transitionend", onEnd);
          if (!card.classList.contains("collapsed")) {
            body.style.maxHeight = "";
          }
        };
        body.addEventListener("transitionend", onEnd);
      } else {
        body.style.maxHeight = "";
      }
    }

    var id = card.dataset.cardId;
    if (id && (collapsedState[id] !== collapsed || !collapseStored)) {
      collapsedState[id] = collapsed;
      collapseStored = storage.set(COLLAPSED_KEY, JSON.stringify(collapsedState));
    }
  }

  // The cards that start collapsed
  var COLLAPSED_BY_DEFAULT = ["log", "music"];

  function initCollapse() {
    var state = Object.assign({}, collapsedState);

    // Collapse these cards if the user has not toggled them
    COLLAPSED_BY_DEFAULT.forEach(function (id) {
      if (!state.hasOwnProperty(id)) state[id] = true;
    });

    // Default profiles card based on whether any profiles exist. With no
    // profiles script, the card starts collapsed.
    if (!state.hasOwnProperty("profiles")) {
      state["profiles"] = typeof ST.profileCount !== "function" || ST.profileCount() === 0;
    }

    $$("[data-card-id]").forEach(function (card) {
      var id = card.dataset.cardId;
      if (state[id]) {
        setCardCollapsed(card, true, false);
      }
    });

    $("main").addEventListener("click", function (e) {
      var header = e.target.closest(".card-header");
      if (!header) return;
      if (e.target.closest(".drag-handle")) return;
      if (e.target.closest(".log-clear-btn")) return;
      if (e.target.closest("#new-profile-btn")) return;
      var card = header.closest("[data-card-id]");
      if (!card) return;
      var willCollapse = !card.classList.contains("collapsed");
      setCardCollapsed(card, willCollapse, true);
      trackEvent("card_toggle", { card: card.dataset.cardId, collapsed: willCollapse });
    });

    // Only a key on the header itself. A button in the header gets its own
    // Enter and Space.
    $("main").addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var header = e.target;
      if (!header.classList || !header.classList.contains("card-header")) return;
      e.preventDefault();
      var card = header.closest("[data-card-id]");
      if (!card) return;
      setCardCollapsed(card, !card.classList.contains("collapsed"), true);
    });
  }

  // ---------- Card Drag-and-Drop ----------

  var ORDER_KEY = "stealthtech-card-order";
  var DEFAULT_ORDER = ["connection", "system", "profiles", "input", "music", "mode", "volume", "eq", "shape", "log"];

  // The stored order is a list of card ids. A stored value of another shape
  // gives the default order.
  function loadOrder() {
    var order = null;
    try {
      order = JSON.parse(storage.get(ORDER_KEY));
    } catch (e) {
      // The default order
    }
    var valid = Array.isArray(order) && order.every(function (id) {
      return typeof id === "string";
    });
    return valid ? order : DEFAULT_ORDER;
  }

  function saveOrder(order) {
    storage.set(ORDER_KEY, JSON.stringify(order));
  }

  function applyOrder(order) {
    var main = $("main");
    if (!main) return;

    // Build lookup of existing cards
    var cards = {};
    $$("[data-card-id]").forEach(function (card) {
      cards[card.dataset.cardId] = card;
    });

    // Ensure connection is always first
    var sorted = ["connection"];
    order.forEach(function (id) {
      if (id !== "connection" && cards[id] && sorted.indexOf(id) === -1) {
        sorted.push(id);
      }
    });
    // A card that the saved order does not have goes after the card that
    // comes before it in the default order
    DEFAULT_ORDER.forEach(function (id, i) {
      if (sorted.indexOf(id) !== -1 || !cards[id]) return;
      var before = sorted.indexOf(DEFAULT_ORDER[i - 1]);
      sorted.splice(before === -1 ? sorted.length : before + 1, 0, id);
    });

    sorted.forEach(function (id) {
      if (cards[id]) main.appendChild(cards[id]);
    });
  }

  function getCurrentOrder() {
    var order = [];
    $$("[data-card-id]").forEach(function (card) {
      order.push(card.dataset.cardId);
    });
    return order;
  }

  function initDragAndDrop() {
    var main = $("main");
    if (!main) return;

    var dropIndicator = document.createElement("div");
    dropIndicator.className = "drop-indicator";
    document.body.appendChild(dropIndicator);

    var dragging = null;
    var placeholder = null;
    var startX = 0;
    var startY = 0;
    var offsetX = 0;
    var offsetY = 0;
    var dragStarted = false;
    var DEAD_ZONE = 5;
    var slots = null;

    // The rectangles of the other cards and of main. A drag measures them one
    // time, and again after a scroll, not on each pointer move.
    function measureSlots() {
      var cards = [];
      $$("[data-card-id]").forEach(function (c) {
        if (c === dragging || c.dataset.pinned === "true" || c.style.display === "none") return;
        var cr = c.getBoundingClientRect();
        cards.push({ el: c, top: cr.top, mid: cr.top + cr.height / 2, bottom: cr.bottom });
      });
      var mainR = main.getBoundingClientRect();
      slots = { cards: cards, left: mainR.left, width: mainR.width };
    }

    // The first card with its middle below the pointer, or null for the end
    function slotAt(y) {
      if (!slots) measureSlots();
      for (var i = 0; i < slots.cards.length; i++) {
        if (y < slots.cards[i].mid) return slots.cards[i];
      }
      return null;
    }

    function forgetSlots() {
      slots = null;
    }

    main.addEventListener("pointerdown", function (e) {
      var handle = e.target.closest(".drag-handle");
      if (!handle) return;
      var card = handle.closest("[data-card-id]");
      if (!card || card.dataset.pinned === "true") return;

      e.preventDefault();
      handle.setPointerCapture(e.pointerId);

      dragging = card;
      startX = e.clientX;
      startY = e.clientY;
      dragStarted = false;

      var rect = card.getBoundingClientRect();
      offsetX = e.clientX - rect.left;
      offsetY = e.clientY - rect.top;

      var onMove = function (ev) {
        if (!dragging) return;

        if (!dragStarted) {
          var dx = ev.clientX - startX;
          var dy = ev.clientY - startY;
          if (Math.sqrt(dx * dx + dy * dy) < DEAD_ZONE) return;
          dragStarted = true;

          // Create placeholder
          var r = dragging.getBoundingClientRect();
          placeholder = document.createElement("div");
          placeholder.className = "card-placeholder";
          placeholder.style.height = r.height + "px";
          dragging.parentNode.insertBefore(placeholder, dragging);

          // Make card fixed
          dragging.classList.add("dragging");
          dragging.style.width = r.width + "px";
          dragging.style.height = r.height + "px";
        }

        dragging.style.left = ev.clientX - offsetX + "px";
        dragging.style.top = ev.clientY - offsetY + "px";

        // Show the drop indicator above the slot, or below the last card
        var slot = slotAt(ev.clientY);
        var last = slots.cards[slots.cards.length - 1];
        if (slot || last) {
          dropIndicator.style.display = "block";
          dropIndicator.style.top = (slot ? slot.top - 2 : last.bottom + 2) + "px";
          dropIndicator.style.left = slots.left + "px";
          dropIndicator.style.width = slots.width + "px";
        }
      };

      var onUp = function () {
        if (!dragging) return;

        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        window.removeEventListener("scroll", forgetSlots, true);

        if (dragStarted) {
          // Find drop target
          var slot = slotAt(parseInt(dragging.style.top, 10) + offsetY);

          // Remove placeholder
          if (placeholder && placeholder.parentNode) {
            placeholder.parentNode.removeChild(placeholder);
          }

          // Reset card styles
          dragging.classList.remove("dragging");
          dragging.style.width = "";
          dragging.style.height = "";
          dragging.style.left = "";
          dragging.style.top = "";
          dragging.style.position = "";

          // Insert at new position
          if (slot) {
            main.insertBefore(dragging, slot.el);
          } else {
            main.appendChild(dragging);
          }

          dropIndicator.style.display = "none";
          saveOrder(getCurrentOrder());
        }

        placeholder = null;
        dragging = null;
        dragStarted = false;
        slots = null;
      };

      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
      window.addEventListener("scroll", forgetSlots, true);
    });
  }

  // ---------- Card Layout Init ----------

  function initCardLayout() {
    applyOrder(loadOrder());
    initCollapse();
    initDragAndDrop();
  }

  // Before the init, so that the reset works also when the init fails
  ST.resetLayout = resetLayout;

  initCardLayout();

  // ---------- Reset Layout ----------

  function resetLayout() {
    storage.remove(COLLAPSED_KEY);
    storage.remove(ORDER_KEY);
    collapsedState = {};
    applyOrder(DEFAULT_ORDER);
    $$("[data-card-id]").forEach(function (card) {
      var collapse = COLLAPSED_BY_DEFAULT.indexOf(card.dataset.cardId) !== -1;
      setCardCollapsed(card, collapse, false);
    });
  }

  var resetBtn = $("#reset-layout-btn");
  if (resetBtn) {
    resetBtn.addEventListener("click", function () {
      resetLayout();
      trackEvent("layout_reset");
    });
  }
})();
