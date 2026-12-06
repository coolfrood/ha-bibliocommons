/**
 * BiblioCommons Library Card for Home Assistant (v0.2.2)
 * Editorial, zero-dependency Shadow DOM Web Component bundled with ha-bibliocommons.
 */

const CARD_VERSION = "0.2.2";

const COVER_PALETTES = [
  ["#2c3539", "#1d2427"],
  ["#4a3728", "#33251b"],
  ["#283d3b", "#1b2b29"],
  ["#4e2a2a", "#361c1c"],
  ["#2f364a", "#1e2330"],
  ["#3e3b32", "#292721"],
];

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function hashIndex(str, mod) {
  let h = 0;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % mod;
}

function formatLongDate(iso) {
  if (!iso) return "No due date";
  const parts = String(iso).slice(0, 10).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return iso;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
}

function formatShortDate(iso) {
  if (!iso) return "No due date";
  const parts = String(iso).slice(0, 10).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return iso;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function formatRelativeDays(days, overdue) {
  if (days === null || days === undefined) return "";
  if (overdue || days < 0) {
    const late = Math.abs(days);
    return late === 1 ? "1 day overdue" : `${late} days overdue`;
  }
  if (days === 0) return "due today";
  if (days === 1) return "due tomorrow";
  return `in ${days} days`;
}

function formatRelativeTime(iso) {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return `${hrs}h ago`;
}

function initialsFromTitle(title) {
  const words = String(title || "Book")
    .replace(/[^a-zA-Z0-9\s]/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "BK";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

class BiblioCommonsLibraryCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = {};
    this._hass = null;
    this._tab = "loans"; // loans | due_soon | overdue | holds
    this._view = "grouped"; // grouped | shelf
    this._query = "";
    this._busyIds = new Set();
    this._refreshing = false;
    this._renewingAll = false;
    this._lastSig = "";
    this._boundClick = (ev) => this._onClick(ev);
    this._boundInput = (ev) => this._onInput(ev);
  }

  connectedCallback() {
    this.shadowRoot.addEventListener("click", this._boundClick);
    this.shadowRoot.addEventListener("input", this._boundInput);
    if (this._hass) this._render(true);
  }

  disconnectedCallback() {
    this.shadowRoot.removeEventListener("click", this._boundClick);
    this.shadowRoot.removeEventListener("input", this._boundInput);
  }

  setConfig(config) {
    this._config = {
      title: "Library",
      subtitle: "WCCLS",
      show_fines: true,
      default_view: "grouped",
      ...config,
    };
    this._view = this._config.default_view === "shelf" ? "shelf" : "grouped";
    this._lastSig = "";
    if (this._hass) this._render(true);
  }

  set hass(hass) {
    this._hass = hass;
    const snap = this._resolveEntities();
    const sig = JSON.stringify([
      snap.loans?.state,
      snap.loans?.attributes?.last_synced,
      snap.overdue?.state,
      snap.dueSoon?.state,
      snap.holds?.state,
      snap.holdsReady?.state,
      snap.fines?.state,
      snap.nextDue?.state,
      (snap.loans?.attributes?.items || []).length,
      (snap.holds?.attributes?.items || []).length,
    ]);
    if (sig !== this._lastSig) {
      this._lastSig = sig;
      this._render(false);
    }
  }

  getCardSize() {
    return 8;
  }

  _resolveEntities() {
    const states = this._hass?.states || {};
    let prefix = this._config.entity_prefix;

    if (!prefix && !this._config.loans_entity) {
      for (const [eid, obj] of Object.entries(states)) {
        if (
          eid.startsWith("sensor.") &&
          eid.endsWith("_loans") &&
          obj?.attributes?.library_url?.includes("bibliocommons.com")
        ) {
          prefix = eid.slice("sensor.".length, -"_loans".length);
          break;
        }
      }
    }

    const pick = (explicit, suffix) => {
      const id = explicit || (prefix ? `sensor.${prefix}_${suffix}` : null);
      return id ? states[id] || null : null;
    };

    return {
      prefix,
      loans: pick(this._config.loans_entity, "loans"),
      overdue: pick(this._config.overdue_entity, "overdue_loans"),
      dueSoon: pick(this._config.due_soon_entity, "due_soon_loans"),
      nextDue: pick(this._config.next_due_entity, "next_due_date"),
      holds: pick(this._config.holds_entity, "holds"),
      holdsReady: pick(this._config.holds_ready_entity, "holds_ready_for_pickup"),
      fines: pick(this._config.fines_entity, "fines"),
    };
  }

  async _onClick(ev) {
    const target = ev.target.closest("[data-action]");
    if (!target || !this._hass) return;

    const action = target.dataset.action;
    if (action === "tab") {
      this._tab = target.dataset.tab;
      this._render(true);
    } else if (action === "view") {
      this._view = target.dataset.view;
      this._render(true);
    } else if (action === "clear-search") {
      this._query = "";
      this._render(true);
    } else if (action === "refresh") {
      if (this._refreshing) return;
      this._refreshing = true;
      this._render(true);
      try {
        await this._hass.callService("bibliocommons", "refresh", {});
      } finally {
        setTimeout(() => {
          this._refreshing = false;
          this._render(true);
        }, 900);
      }
    } else if (action === "renew-due-soon") {
      if (this._renewingAll) return;
      this._renewingAll = true;
      this._render(true);
      try {
        await this._hass.callService("bibliocommons", "renew_all_eligible", {
          due_soon_only: true,
        });
      } finally {
        setTimeout(() => {
          this._renewingAll = false;
          this._render(true);
        }, 1200);
      }
    } else if (action === "renew-one") {
      const cid = target.dataset.checkoutId;
      if (!cid || this._busyIds.has(cid)) return;
      this._busyIds.add(cid);
      this._render(true);
      try {
        await this._hass.callService("bibliocommons", "renew_loan", {
          checkout_ids: [cid],
        });
      } finally {
        setTimeout(() => {
          this._busyIds.delete(cid);
          this._render(true);
        }, 1200);
      }
    }
  }

  _onInput(ev) {
    if (ev.target && ev.target.id === "bc-search") {
      this._query = ev.target.value || "";
      this._renderItemsOnly();
    }
  }

  _coverHtml(item, size = "md") {
    const cls = size === "lg" ? "cover cover-lg" : "cover";
    const [c1, c2] = COVER_PALETTES[hashIndex(item.title, COVER_PALETTES.length)];
    const monogram = escapeHtml(initialsFromTitle(item.title));
    const kind = escapeHtml((item.format || item.material_type || "Book").slice(0, 18));
    const imgTag = item.cover_url
      ? `<img src="${escapeHtml(item.cover_url)}" alt="${escapeHtml(item.title)}" loading="lazy" onerror="this.remove()" />`
      : "";
    return `<div class="${cls}" style="background:linear-gradient(160deg, ${c1}, ${c2})">
      <div class="cover-fallback">
        <span class="cover-monogram">${monogram}</span>
        <span class="cover-rule"></span>
        <span class="cover-kind">${kind}</span>
      </div>
      ${imgTag}
    </div>`;
  }

  _renderLoanCard(item) {
    const dueLabel = formatShortDate(item.due_date);
    const rel = formatRelativeDays(item.days_until_due, item.overdue);
    const statusCls = item.overdue
      ? "txt-danger"
      : item.due_soon
      ? "txt-warn"
      : "txt-muted";

    const busy = this._busyIds.has(item.checkout_id);
    const metaParts = [];
    if (item.format) metaParts.push(escapeHtml(item.format));
    if (rel) metaParts.push(`<span class="${statusCls}">${escapeHtml(rel)}</span>`);

    const footerAction = item.renewable
      ? `<button class="text-action" data-action="renew-one" data-checkout-id="${escapeHtml(item.checkout_id)}" ${busy ? "disabled" : ""}>
           ${busy ? "Renewing..." : `Renew · ${item.times_renewed || 0}×`}
         </button>`
      : `<span class="txt-quiet">${item.material_type === "DIGITAL" ? "Digital" : `Renewed ${item.times_renewed || 0}×`}</span>`;

    const titleEl = item.url
      ? `<a class="book-title" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>`
      : `<div class="book-title">${escapeHtml(item.title)}</div>`;

    return `<article class="book-item ${item.overdue ? "is-overdue" : ""}">
      ${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener" class="cover-link">${this._coverHtml(item)}</a>` : this._coverHtml(item)}
      <div class="book-body">
        <div>
          ${titleEl}
          ${item.author ? `<div class="book-author">${escapeHtml(item.author)}</div>` : ""}
          <div class="book-meta">${metaParts.join(' <span class="dot">·</span> ')}</div>
        </div>
        <div class="book-footer">
          <span class="due-date">${escapeHtml(dueLabel)}</span>
          ${footerAction}
        </div>
      </div>
    </article>`;
  }

  _renderShelfItem(item) {
    const rel = item.overdue
      ? `${Math.abs(item.days_until_due || 0)}d overdue`
      : item.days_until_due === 0
      ? "Due today"
      : item.days_until_due === 1
      ? "Due tomorrow"
      : `Due ${formatShortDate(item.due_date)}`;
    const relCls = item.overdue ? "txt-danger" : item.due_soon ? "txt-warn" : "txt-quiet";

    const content = `
      <div class="shelf-cover-box">
        ${this._coverHtml(item, "lg")}
      </div>
      <div class="shelf-title">${escapeHtml(item.title)}</div>
      ${item.author ? `<div class="shelf-author">${escapeHtml(item.author)}</div>` : ""}
      <div class="shelf-due ${relCls}">${escapeHtml(rel)}</div>
    `;
    return item.url
      ? `<a class="shelf-item" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${content}</a>`
      : `<div class="shelf-item">${content}</div>`;
  }

  _renderHoldCard(item) {
    let statusCls = "txt-muted";
    let statusText = item.position ? `Queue #${item.position}` : "Waiting";
    if (item.status === "READY_FOR_PICKUP") {
      statusCls = "txt-ready";
      statusText = item.expiry_date
        ? `Ready for pickup · by ${formatShortDate(item.expiry_date)}`
        : "Ready for pickup";
    } else if (item.status === "IN_TRANSIT") {
      statusText = "In transit";
    } else if (item.status === "SUSPENDED") {
      statusText = "Paused";
    }

    const titleEl = item.url
      ? `<a class="book-title" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>`
      : `<div class="book-title">${escapeHtml(item.title)}</div>`;

    return `<article class="book-item">
      ${this._coverHtml(item)}
      <div class="book-body">
        <div>
          ${titleEl}
          ${item.author ? `<div class="book-author">${escapeHtml(item.author)}</div>` : ""}
          <div class="book-meta"><span class="${statusCls}">${escapeHtml(statusText)}</span></div>
        </div>
        ${item.pickup_branch ? `<div class="book-footer"><span class="txt-quiet">${escapeHtml(item.pickup_branch)}</span></div>` : ""}
      </div>
    </article>`;
  }

  _buildItemsHtml(snap) {
    const q = this._query.trim().toLowerCase();
    const match = (item) =>
      !q ||
      (item.title || "").toLowerCase().includes(q) ||
      (item.author || "").toLowerCase().includes(q) ||
      (item.format || "").toLowerCase().includes(q);

    if (this._tab === "holds") {
      const holds = (snap.holds?.attributes?.items || []).filter(match);
      if (holds.length === 0) {
        return `<div class="empty-state">
          <div class="empty-title">${q ? "No matching holds" : "No active holds"}</div>
          <div class="empty-sub">${q ? "Try clearing your search filter." : "Reserved items will appear here with queue position and pickup dates."}</div>
        </div>`;
      }
      return `<div class="book-grid">${holds.map((h) => this._renderHoldCard(h)).join("")}</div>`;
    }

    let source = snap.loans?.attributes?.items || [];
    if (this._tab === "overdue") source = snap.overdue?.attributes?.items || [];
    else if (this._tab === "due_soon") source = snap.dueSoon?.attributes?.items || [];

    const items = source.filter(match);
    if (items.length === 0) {
      const labelMap = {
        loans: ["No checked-out items", "Your current library checkouts will appear here."],
        overdue: ["Nothing overdue", "All checked-out items are on time."],
        due_soon: ["Nothing due in the next 3 days", "Enjoy your reading."],
      };
      const [et, es] = q ? ["No matching titles", "Try a different title or author."] : labelMap[this._tab];
      return `<div class="empty-state">
        <div class="empty-title">${escapeHtml(et)}</div>
        <div class="empty-sub">${escapeHtml(es)}</div>
      </div>`;
    }

    if (this._view === "shelf") {
      return `<div class="shelf-grid">${items.map((it) => this._renderShelfItem(it)).join("")}</div>`;
    }

    const groups = new Map();
    for (const item of items) {
      const key = item.due_date || "none";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }

    let html = "";
    for (const [dueKey, groupItems] of groups.entries()) {
      const first = groupItems[0];
      const dateStr = dueKey === "none" ? "No Due Date" : formatLongDate(dueKey);
      const rel = formatRelativeDays(first.days_until_due, first.overdue);
      const dateCls = first.overdue
        ? "group-date txt-danger"
        : first.due_soon
        ? "group-date txt-warn"
        : "group-date";

      html += `<section class="due-group">
        <div class="group-hdr">
          <div class="group-left">
            <h2 class="${dateCls}">${escapeHtml(dateStr)}</h2>
            ${rel ? `<span class="group-rel">${escapeHtml(rel)}</span>` : ""}
          </div>
          <span class="group-count">${groupItems.length} ${groupItems.length === 1 ? "book" : "books"}</span>
        </div>
        <div class="book-grid">
          ${groupItems.map((it) => this._renderLoanCard(it)).join("")}
        </div>
      </section>`;
    }
    return html;
  }

  _renderItemsOnly() {
    const container = this.shadowRoot.getElementById("bc-items");
    const clearBtn = this.shadowRoot.getElementById("bc-clear");
    if (clearBtn) clearBtn.style.display = this._query ? "inline-flex" : "none";
    if (!container || !this._hass) return;
    container.innerHTML = this._buildItemsHtml(this._resolveEntities());
  }

  _render(force) {
    if (!this._hass) return;
    const snap = this._resolveEntities();

    if (!snap.loans) {
      this.shadowRoot.innerHTML = `<div style="padding:28px;color:var(--primary-text-color)">
        <strong>BiblioCommons Library</strong><br>
        <span style="color:var(--secondary-text-color)">Configure <code>entity_prefix</code> in the card YAML.</span>
      </div>`;
      return;
    }

    const loansCount = Number(snap.loans?.state || 0);
    const overdueCount = Number(snap.overdue?.state || 0);
    const dueSoonCount = Number(snap.dueSoon?.state || 0);
    const holdsCount = Number(snap.holds?.state || 0);
    const readyCount = Number(snap.holdsReady?.state || 0);
    const finesVal = Number(snap.fines?.state || 0);
    const fineItems = snap.fines?.attributes?.items || [];
    const syncedText = formatRelativeTime(snap.loans?.attributes?.last_synced);
    const nextDueStr =
      snap.nextDue?.state && snap.nextDue.state !== "unknown"
        ? formatShortDate(snap.nextDue.state)
        : "";
    const libUrl = snap.loans?.attributes?.library_url || "";

    const showFines = this._config.show_fines !== false && finesVal > 0;
    const finesDetail = fineItems.length
      ? fineItems
          .map((f) => `${f.title || "Library Fee"} ($${Number(f.amount || 0).toFixed(2)})`)
          .join(" · ")
      : "Balance due on account";

    const dueSoonRenewable = (snap.loans?.attributes?.items || []).filter(
      (i) => i.renewable && (i.due_soon || i.overdue)
    ).length;

    const searchFocused =
      this.shadowRoot.activeElement && this.shadowRoot.activeElement.id === "bc-search";

    const kickerParts = [];
    if (this._config.subtitle) kickerParts.push(this._config.subtitle);
    if (syncedText) kickerParts.push(`Synced ${syncedText}`);
    if (nextDueStr) kickerParts.push(`Next return ${nextDueStr}`);

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          font-family: var(--paper-font-body1_-_font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
          color: var(--primary-text-color);
          --bc-serif: Georgia, "Iowan Old Style", "Palatino Linotype", "Book Antiqua", serif;
          --bc-ink: var(--primary-text-color, #18181b);
          --bc-muted: var(--secondary-text-color, #6b7280);
          --bc-surface: var(--card-background-color, #ffffff);
          --bc-rule: var(--divider-color, rgba(127, 127, 127, 0.22));
          --bc-danger: #b91c1c;
          --bc-warn: #b45309;
          --bc-ready: #15803d;
        }
        * { box-sizing: border-box; }
        .page {
          max-width: 1240px;
          margin: 0 auto;
          padding: 20px 24px 44px;
        }

        /* Editorial Masthead */
        .masthead {
          display: flex;
          flex-wrap: wrap;
          align-items: flex-end;
          justify-content: space-between;
          gap: 16px;
          padding-bottom: 16px;
        }
        .kicker {
          font-size: 11px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.11em;
          color: var(--bc-muted);
          margin-bottom: 4px;
        }
        .masthead-title {
          font-family: var(--bc-serif);
          font-size: 34px;
          font-weight: 400;
          letter-spacing: -0.02em;
          line-height: 1.08;
          margin: 0;
          color: var(--bc-ink);
        }
        .masthead-actions {
          display: flex;
          align-items: center;
          gap: 18px;
          flex-wrap: wrap;
        }
        .link-btn {
          appearance: none;
          border: none;
          background: transparent;
          color: var(--bc-ink);
          font-family: inherit;
          font-size: 13px;
          font-weight: 500;
          padding: 4px 0;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          text-decoration: none;
          border-bottom: 1px solid transparent;
          transition: border-color 0.15s ease, opacity 0.15s ease;
        }
        .link-btn:hover { border-bottom-color: var(--bc-ink); }
        .link-btn:disabled { opacity: 0.45; cursor: default; }
        .link-btn ha-icon { --mdc-icon-size: 15px; opacity: 0.72; }
        .link-btn.solid {
          background: var(--bc-ink);
          color: var(--bc-surface);
          padding: 6px 13px;
          border-radius: 4px;
          border-bottom: none;
        }
        .link-btn.solid:hover { opacity: 0.86; }
        .link-btn.solid ha-icon { opacity: 1; }

        /* Editorial Ledger Strip (replaces 4 SaaS KPI boxes) */
        .ledger {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          border-top: 1.5px solid var(--bc-ink);
          border-bottom: 1px solid var(--bc-rule);
          margin-bottom: 18px;
        }
        @media (max-width: 680px) {
          .ledger { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        .ledger-cell {
          appearance: none;
          border: none;
          background: transparent;
          color: var(--bc-ink);
          font-family: inherit;
          text-align: left;
          padding: 14px 16px 13px;
          cursor: pointer;
          position: relative;
          border-right: 1px solid var(--bc-rule);
          transition: background 0.12s ease;
        }
        .ledger-cell:last-child { border-right: none; }
        .ledger-cell:hover { background: rgba(127, 127, 127, 0.05); }
        .ledger-cell.active::after {
          content: "";
          position: absolute;
          left: 0;
          right: 0;
          bottom: -1px;
          height: 2.5px;
          background: var(--bc-ink);
        }
        .ledger-num {
          font-family: var(--bc-serif);
          font-size: 30px;
          font-weight: 400;
          line-height: 1.05;
          font-variant-numeric: tabular-nums;
          color: var(--bc-ink);
        }
        .ledger-num.is-danger { color: var(--bc-danger); }
        .ledger-num.is-warn { color: var(--bc-warn); }
        .ledger-num.is-ready { color: var(--bc-ready); }
        .ledger-label {
          font-size: 12px;
          font-weight: 500;
          color: var(--bc-muted);
          margin-top: 4px;
          letter-spacing: 0.01em;
        }

        /* Quiet Fine Notice */
        .fine-note {
          display: flex;
          align-items: baseline;
          gap: 10px;
          flex-wrap: wrap;
          padding: 10px 14px;
          margin-bottom: 18px;
          border-left: 3px solid var(--bc-warn);
          background: rgba(180, 83, 9, 0.06);
          font-size: 13px;
        }
        .fine-note strong {
          font-weight: 600;
          color: var(--bc-ink);
        }
        .fine-note span { color: var(--bc-muted); }

        /* Controls Bar (underlined tabs + flat search) */
        .controls {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          margin-bottom: 24px;
          border-bottom: 1px solid var(--bc-rule);
          padding-bottom: 8px;
        }
        .tabs {
          display: flex;
          align-items: center;
          gap: 20px;
          flex-wrap: wrap;
        }
        .tab-link {
          appearance: none;
          border: none;
          background: transparent;
          color: var(--bc-muted);
          font-family: inherit;
          font-size: 13.5px;
          font-weight: 500;
          padding: 4px 0 10px;
          margin-bottom: -9px;
          cursor: pointer;
          border-bottom: 2px solid transparent;
          transition: color 0.14s ease, border-color 0.14s ease;
        }
        .tab-link:hover { color: var(--bc-ink); }
        .tab-link.active {
          color: var(--bc-ink);
          font-weight: 600;
          border-bottom-color: var(--bc-ink);
        }
        .tab-num {
          font-size: 12px;
          opacity: 0.65;
          margin-left: 4px;
          font-variant-numeric: tabular-nums;
        }

        .controls-right {
          display: flex;
          align-items: center;
          gap: 14px;
        }
        .search-box {
          position: relative;
          display: flex;
          align-items: center;
        }
        .search-box ha-icon.search-ic {
          position: absolute;
          left: 0;
          --mdc-icon-size: 16px;
          color: var(--bc-muted);
          pointer-events: none;
        }
        .search-box input {
          width: 220px;
          padding: 4px 22px 4px 24px;
          border: none;
          background: transparent;
          color: var(--bc-ink);
          font-family: inherit;
          font-size: 13px;
          outline: none;
        }
        .search-box input::placeholder { color: var(--bc-muted); opacity: 0.8; }
        .clear-btn {
          position: absolute;
          right: 0;
          border: none;
          background: transparent;
          color: var(--bc-muted);
          cursor: pointer;
          padding: 2px;
          display: inline-flex;
        }
        .clear-btn ha-icon { --mdc-icon-size: 14px; }

        .view-switch {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          border-left: 1px solid var(--bc-rule);
          padding-left: 12px;
        }
        .view-btn {
          appearance: none;
          border: none;
          background: transparent;
          color: var(--bc-muted);
          opacity: 0.55;
          cursor: pointer;
          padding: 4px 5px;
          display: inline-flex;
          transition: opacity 0.14s ease, color 0.14s ease;
        }
        .view-btn ha-icon { --mdc-icon-size: 18px; }
        .view-btn:hover { opacity: 0.85; color: var(--bc-ink); }
        .view-btn.active { opacity: 1; color: var(--bc-ink); }

        /* Due-Date Sections */
        .due-group { margin-bottom: 30px; }
        .group-hdr {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 12px;
          padding-bottom: 8px;
          margin-bottom: 16px;
          border-bottom: 1px solid var(--bc-rule);
        }
        .group-left {
          display: flex;
          align-items: baseline;
          gap: 10px;
          flex-wrap: wrap;
        }
        .group-date {
          font-family: var(--bc-serif);
          font-size: 19px;
          font-weight: 400;
          margin: 0;
          color: var(--bc-ink);
        }
        .group-rel {
          font-size: 13px;
          color: var(--bc-muted);
        }
        .group-count {
          font-size: 12px;
          color: var(--bc-muted);
          font-variant-numeric: tabular-nums;
        }

        /* Book Grid */
        .book-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(310px, 1fr));
          gap: 18px 24px;
        }
        .book-item {
          display: flex;
          gap: 15px;
          padding: 12px 14px;
          background: var(--bc-surface);
          border-radius: 6px;
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
          transition: box-shadow 0.16s ease, transform 0.14s ease;
        }
        .book-item:hover {
          transform: translateY(-1px);
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.08);
        }
        .book-item.is-overdue {
          border-left: 3px solid var(--bc-danger);
        }

        /* Physical-feeling Book Covers */
        .cover-link { display: block; flex-shrink: 0; text-decoration: none; }
        .cover {
          position: relative;
          width: 64px;
          height: 96px;
          border-radius: 3px;
          overflow: hidden;
          flex-shrink: 0;
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18), 0 1px 2px rgba(0, 0, 0, 0.12);
        }
        .cover img {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          object-fit: cover;
          display: block;
        }
        .cover-fallback {
          position: absolute;
          inset: 0;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          color: rgba(255, 255, 255, 0.92);
          padding: 8px 6px;
          text-align: center;
        }
        .cover-monogram {
          font-family: var(--bc-serif);
          font-size: 20px;
          letter-spacing: 0.04em;
        }
        .cover-rule {
          width: 18px;
          height: 1px;
          background: rgba(255, 255, 255, 0.35);
          margin: 5px 0;
        }
        .cover-kind {
          font-size: 8.5px;
          line-height: 1.2;
          opacity: 0.78;
          text-transform: uppercase;
          letter-spacing: 0.06em;
        }

        .book-body {
          flex: 1;
          min-width: 0;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 8px;
        }
        .book-title {
          font-size: 14.5px;
          font-weight: 600;
          line-height: 1.3;
          color: var(--bc-ink);
          text-decoration: none;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        a.book-title:hover { text-decoration: underline; text-underline-offset: 2px; }
        .book-author {
          font-size: 12.5px;
          color: var(--bc-muted);
          margin-top: 2px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .book-meta {
          font-size: 12px;
          color: var(--bc-muted);
          margin-top: 5px;
        }
        .dot { opacity: 0.5; margin: 0 3px; }

        .book-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding-top: 6px;
          border-top: 1px solid var(--bc-rule);
          font-size: 12px;
        }
        .due-date {
          color: var(--bc-muted);
          font-variant-numeric: tabular-nums;
        }
        .text-action {
          appearance: none;
          border: none;
          background: transparent;
          color: var(--bc-ink);
          font-family: inherit;
          font-size: 12px;
          font-weight: 600;
          padding: 0;
          cursor: pointer;
          text-decoration: underline;
          text-decoration-color: var(--bc-rule);
          text-underline-offset: 3px;
          transition: text-decoration-color 0.14s ease, opacity 0.14s ease;
        }
        .text-action:hover { text-decoration-color: var(--bc-ink); }
        .text-action:disabled { opacity: 0.45; cursor: default; }

        .txt-danger { color: var(--bc-danger) !important; font-weight: 600; }
        .txt-warn { color: var(--bc-warn) !important; font-weight: 600; }
        .txt-ready { color: var(--bc-ready) !important; font-weight: 600; }
        .txt-muted { color: var(--bc-muted); }
        .txt-quiet { color: var(--bc-muted); font-size: 12px; }

        /* Pure Gallery Cover Wall */
        .shelf-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
          gap: 24px 18px;
        }
        .shelf-item {
          display: flex;
          flex-direction: column;
          text-decoration: none;
          color: inherit;
          transition: transform 0.16s ease;
        }
        .shelf-item:hover { transform: translateY(-3px); }
        .shelf-cover-box {
          width: 100%;
          aspect-ratio: 2 / 3;
          margin-bottom: 9px;
        }
        .cover-lg {
          width: 100%;
          height: 100%;
          border-radius: 3px;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18), 0 1px 3px rgba(0, 0, 0, 0.12);
        }
        .shelf-title {
          font-size: 13px;
          font-weight: 600;
          line-height: 1.28;
          color: var(--bc-ink);
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .shelf-author {
          font-size: 11.5px;
          color: var(--bc-muted);
          margin-top: 2px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .shelf-due {
          font-size: 11.5px;
          margin-top: 4px;
          font-variant-numeric: tabular-nums;
        }

        /* Empty State */
        .empty-state {
          padding: 48px 20px;
          text-align: center;
          color: var(--bc-muted);
        }
        .empty-title {
          font-family: var(--bc-serif);
          font-size: 20px;
          color: var(--bc-ink);
        }
        .empty-sub { font-size: 13px; margin-top: 6px; }

        @keyframes bc-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .spin { animation: bc-spin 0.9s linear infinite; }
      </style>

      <div class="page">
        <header class="masthead">
          <div>
            ${kickerParts.length ? `<div class="kicker">${escapeHtml(kickerParts.join(" · "))}</div>` : ""}
            <h1 class="masthead-title">${escapeHtml(this._config.title)}</h1>
          </div>
          <div class="masthead-actions">
            ${libUrl ? `<a class="link-btn" href="${escapeHtml(libUrl)}" target="_blank" rel="noopener">Open catalog</a>` : ""}
            <button class="link-btn" data-action="refresh" ${this._refreshing ? "disabled" : ""}>
              <ha-icon icon="mdi:refresh" class="${this._refreshing ? "spin" : ""}"></ha-icon>
              <span>${this._refreshing ? "Syncing..." : "Refresh"}</span>
            </button>
            <button class="link-btn ${dueSoonRenewable > 0 ? "solid" : ""}" data-action="renew-due-soon" ${this._renewingAll ? "disabled" : ""}>
              <ha-icon icon="mdi:autorenew" class="${this._renewingAll ? "spin" : ""}"></ha-icon>
              <span>${this._renewingAll ? "Renewing..." : dueSoonRenewable > 0 ? `Renew due soon (${dueSoonRenewable})` : "Renew due soon"}</span>
            </button>
          </div>
        </header>

        <section class="ledger">
          <button class="ledger-cell ${this._tab === "loans" ? "active" : ""}" data-action="tab" data-tab="loans">
            <div class="ledger-num">${loansCount}</div>
            <div class="ledger-label">Checked out</div>
          </button>
          <button class="ledger-cell ${this._tab === "overdue" ? "active" : ""}" data-action="tab" data-tab="overdue">
            <div class="ledger-num ${overdueCount > 0 ? "is-danger" : ""}">${overdueCount}</div>
            <div class="ledger-label">Overdue</div>
          </button>
          <button class="ledger-cell ${this._tab === "due_soon" ? "active" : ""}" data-action="tab" data-tab="due_soon">
            <div class="ledger-num ${dueSoonCount > 0 ? "is-warn" : ""}">${dueSoonCount}</div>
            <div class="ledger-label">Due in 3 days</div>
          </button>
          <button class="ledger-cell ${this._tab === "holds" ? "active" : ""}" data-action="tab" data-tab="holds">
            <div class="ledger-num ${readyCount > 0 ? "is-ready" : ""}">${readyCount}</div>
            <div class="ledger-label">Ready for pickup${holdsCount > 0 ? ` (${holdsCount} holds)` : ""}</div>
          </button>
        </section>

        ${
          showFines
            ? `<div class="fine-note">
                 <strong>Account balance: $${finesVal.toFixed(2)}</strong>
                 <span>${escapeHtml(finesDetail)}</span>
               </div>`
            : ""
        }

        <div class="controls">
          <nav class="tabs">
            <button class="tab-link ${this._tab === "loans" ? "active" : ""}" data-action="tab" data-tab="loans">All Loans<span class="tab-num">${loansCount}</span></button>
            <button class="tab-link ${this._tab === "due_soon" ? "active" : ""}" data-action="tab" data-tab="due_soon">Due Soon<span class="tab-num">${dueSoonCount}</span></button>
            <button class="tab-link ${this._tab === "overdue" ? "active" : ""}" data-action="tab" data-tab="overdue">Overdue<span class="tab-num">${overdueCount}</span></button>
            <button class="tab-link ${this._tab === "holds" ? "active" : ""}" data-action="tab" data-tab="holds">Holds<span class="tab-num">${holdsCount}</span></button>
          </nav>
          <div class="controls-right">
            <div class="search-box">
              <ha-icon icon="mdi:magnify" class="search-ic"></ha-icon>
              <input id="bc-search" type="text" placeholder="Search title or author..." value="${escapeHtml(this._query)}" />
              <button id="bc-clear" class="clear-btn" data-action="clear-search" style="display:${this._query ? "inline-flex" : "none"}" title="Clear">
                <ha-icon icon="mdi:close"></ha-icon>
              </button>
            </div>
            ${
              this._tab !== "holds"
                ? `<div class="view-switch">
                     <button class="view-btn ${this._view === "grouped" ? "active" : ""}" data-action="view" data-view="grouped" title="Grouped by due date">
                       <ha-icon icon="mdi:view-agenda-outline"></ha-icon>
                     </button>
                     <button class="view-btn ${this._view === "shelf" ? "active" : ""}" data-action="view" data-view="shelf" title="Cover wall">
                       <ha-icon icon="mdi:view-grid-outline"></ha-icon>
                     </button>
                   </div>`
                : ""
            }
          </div>
        </div>

        <div id="bc-items">${this._buildItemsHtml(snap)}</div>
      </div>
    `;

    if (searchFocused) {
      const inp = this.shadowRoot.getElementById("bc-search");
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  }
}

if (!customElements.get("bibliocommons-library-card")) {
  customElements.define("bibliocommons-library-card", BiblioCommonsLibraryCard);
}

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "bibliocommons-library-card")) {
  window.customCards.push({
    type: "bibliocommons-library-card",
    name: "BiblioCommons Library Card",
    description:
      "Editorial bookshop-style library dashboard with real covers, due-date grouping, and one-click renewals.",
    preview: false,
  });
}

console.info(
  `%c BIBLIOCOMMONS-LIBRARY-CARD %c v${CARD_VERSION} `,
  "color:#fff;background:#18181b;font-weight:700;padding:2px 6px;",
  "color:#18181b;background:#e4e4e7;font-weight:700;padding:2px 6px;"
);
