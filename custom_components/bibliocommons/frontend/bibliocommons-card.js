/**
 * BiblioCommons Library Card for Home Assistant (v0.2.0)
 * Zero-dependency Shadow DOM Web Component bundled with ha-bibliocommons.
 */

const CARD_VERSION = "0.2.1";

const COVER_PALETTES = [
  ["#1e3a5f", "#2d5a8c"],
  ["#3b2c59", "#5c4587"],
  ["#1f4d43", "#2e7264"],
  ["#6b2d3c", "#944054"],
  ["#4a3b2c", "#735c45"],
  ["#2c4257", "#416382"],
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

function formatShortDate(iso) {
  if (!iso) return "No due date";
  const parts = String(iso).slice(0, 10).split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return iso;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString(undefined, {
    weekday: "short",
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
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `in ${days} days`;
}

function formatRelativeTime(iso) {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return "Synced just now";
  if (mins < 60) return `Synced ${mins}m ago`;
  const hrs = Math.round(mins / 60);
  return `Synced ${hrs}h ago`;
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
      // Auto-discover first BiblioCommons loans sensor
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
    const kind = escapeHtml((item.format || item.material_type || "Item").slice(0, 18));
    const imgTag = item.cover_url
      ? `<img src="${escapeHtml(item.cover_url)}" alt="${escapeHtml(item.title)}" loading="lazy" onerror="this.remove()" />`
      : "";
    return `<div class="${cls} cover-wrap" style="background:linear-gradient(145deg, ${c1}, ${c2})">
      <div class="cover-fallback">
        <span class="cover-monogram">${monogram}</span>
        <span class="cover-kind">${kind}</span>
      </div>
      ${imgTag}
    </div>`;
  }

  _renderLoanCard(item) {
    const dueLabel = formatShortDate(item.due_date);
    const rel = formatRelativeDays(item.days_until_due, item.overdue);
    const badgeClass = item.overdue
      ? "badge badge-danger"
      : item.due_soon
      ? "badge badge-warn"
      : "badge badge-neutral";

    const busy = this._busyIds.has(item.checkout_id);
    const renewControl = item.renewable
      ? `<button class="renew-btn" data-action="renew-one" data-checkout-id="${escapeHtml(item.checkout_id)}" ${busy ? "disabled" : ""}>
           <ha-icon icon="mdi:autorenew" class="${busy ? "spin" : ""}"></ha-icon>
           <span>${busy ? "Renewing..." : `Renew (${item.times_renewed || 0}x)`}</span>
         </button>`
      : `<span class="meta-pill">
           <ha-icon icon="${item.material_type === "DIGITAL" ? "mdi:tablet" : "mdi:lock-outline"}"></ha-icon>
           <span>${item.material_type === "DIGITAL" ? "Digital" : `${item.times_renewed || 0}x`}</span>
         </span>`;

    const titleEl = item.url
      ? `<a class="book-title" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>`
      : `<div class="book-title">${escapeHtml(item.title)}</div>`;

    return `<article class="book-card ${item.overdue ? "is-overdue" : item.due_soon ? "is-soon" : ""}">
      ${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener" class="cover-link">${this._coverHtml(item)}</a>` : this._coverHtml(item)}
      <div class="book-body">
        <div class="book-top">
          ${titleEl}
          ${item.author ? `<div class="book-author">${escapeHtml(item.author)}</div>` : ""}
        </div>
        <div class="book-meta">
          ${item.format ? `<span class="format-tag">${escapeHtml(item.format)}</span>` : ""}
          <span class="${badgeClass}">${escapeHtml(rel || dueLabel)}</span>
        </div>
        <div class="book-footer">
          <span class="due-caption">${escapeHtml(dueLabel)}</span>
          ${renewControl}
        </div>
      </div>
    </article>`;
  }

  _renderShelfItem(item) {
    const badgeClass = item.overdue
      ? "shelf-badge badge-danger"
      : item.due_soon
      ? "shelf-badge badge-warn"
      : "shelf-badge badge-neutral";
    const shortDue = item.overdue
      ? `${Math.abs(item.days_until_due || 0)}d late`
      : item.days_until_due === 0
      ? "Today"
      : item.days_until_due === 1
      ? "Tmrw"
      : formatShortDate(item.due_date).replace(/^[A-Za-z]+,\s*/, "");

    const content = `
      <div class="shelf-cover-box">
        ${this._coverHtml(item, "lg")}
        <span class="${badgeClass}">${escapeHtml(shortDue)}</span>
      </div>
      <div class="shelf-title">${escapeHtml(item.title)}</div>
      ${item.author ? `<div class="shelf-author">${escapeHtml(item.author)}</div>` : ""}
    `;
    return item.url
      ? `<a class="shelf-card" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${content}</a>`
      : `<div class="shelf-card">${content}</div>`;
  }

  _renderHoldCard(item) {
    let statusClass = "badge badge-neutral";
    let statusIcon = "mdi:clock-outline";
    let statusText = item.position ? `#${item.position} in queue` : "Waiting";

    if (item.status === "READY_FOR_PICKUP") {
      statusClass = "badge badge-success";
      statusIcon = "mdi:check-circle-outline";
      statusText = item.expiry_date
        ? `Ready · pick up by ${formatShortDate(item.expiry_date)}`
        : "Ready for pickup";
    } else if (item.status === "IN_TRANSIT") {
      statusClass = "badge badge-info";
      statusIcon = "mdi:truck-delivery-outline";
      statusText = "In transit";
    } else if (item.status === "SUSPENDED") {
      statusIcon = "mdi:pause-circle-outline";
      statusText = "Paused";
    }

    const titleEl = item.url
      ? `<a class="book-title" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>`
      : `<div class="book-title">${escapeHtml(item.title)}</div>`;

    return `<article class="book-card ${item.status === "READY_FOR_PICKUP" ? "is-ready" : ""}">
      ${this._coverHtml(item)}
      <div class="book-body">
        <div class="book-top">
          ${titleEl}
          ${item.author ? `<div class="book-author">${escapeHtml(item.author)}</div>` : ""}
        </div>
        <div class="book-meta">
          <span class="${statusClass}"><ha-icon icon="${statusIcon}"></ha-icon> ${escapeHtml(statusText)}</span>
        </div>
        ${item.pickup_branch ? `<div class="book-footer"><span class="due-caption"><ha-icon icon="mdi:map-marker-outline"></ha-icon> ${escapeHtml(item.pickup_branch)}</span></div>` : ""}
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
          <ha-icon icon="mdi:bookmark-check-outline"></ha-icon>
          <div class="empty-title">${q ? "No matching holds" : "No active holds"}</div>
          <div class="empty-sub">${q ? "Try clearing your search filter." : "Items you reserve at WCCLS will appear here with queue position and pickup alerts."}</div>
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
        loans: ["No checked-out items", "Your current library checkouts will show up here."],
        overdue: ["All caught up", "No overdue items on your account."],
        due_soon: ["Nothing due soon", "No items due within the next 3 days."],
      };
      const [et, es] = q ? ["No matching books", "Try a different title or author."] : labelMap[this._tab];
      return `<div class="empty-state">
        <ha-icon icon="mdi:book-check-outline"></ha-icon>
        <div class="empty-title">${escapeHtml(et)}</div>
        <div class="empty-sub">${escapeHtml(es)}</div>
      </div>`;
    }

    if (this._view === "shelf") {
      return `<div class="shelf-grid">${items.map((it) => this._renderShelfItem(it)).join("")}</div>`;
    }

    // Group by due_date
    const groups = new Map();
    for (const item of items) {
      const key = item.due_date || "none";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }

    let html = "";
    for (const [dueKey, groupItems] of groups.entries()) {
      const first = groupItems[0];
      const dateStr = dueKey === "none" ? "No Due Date" : formatShortDate(dueKey);
      const rel = formatRelativeDays(first.days_until_due, first.overdue);
      const grpCls = first.overdue
        ? "group-hdr group-danger"
        : first.due_soon
        ? "group-hdr group-warn"
        : "group-hdr";

      html += `<section class="due-group">
        <div class="${grpCls}">
          <div class="group-left">
            <span class="group-dot"></span>
            <span class="group-date">${escapeHtml(dateStr)}</span>
            ${rel ? `<span class="group-rel">${escapeHtml(rel)}</span>` : ""}
          </div>
          <span class="group-count">${groupItems.length} ${groupItems.length === 1 ? "item" : "items"}</span>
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
      this.shadowRoot.innerHTML = `<ha-card style="padding:24px">
        <div style="font-weight:600;margin-bottom:6px">BiblioCommons Library Card</div>
        <div style="color:var(--secondary-text-color)">Could not find a BiblioCommons loans sensor. Configure <code>entity_prefix</code> in card YAML.</div>
      </ha-card>`;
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
    const nextDueStr = snap.nextDue?.state && snap.nextDue.state !== "unknown"
      ? formatShortDate(snap.nextDue.state)
      : "";
    const libUrl = snap.loans?.attributes?.library_url || "";

    const showFines = this._config.show_fines !== false && finesVal > 0;
    const finesDetail = fineItems.length
      ? fineItems
          .map((f) => `${f.title || "Library Fee"} ($${Number(f.amount || 0).toFixed(2)})`)
          .join(" · ")
      : "Balance due on your account";

    const dueSoonRenewable = (snap.loans?.attributes?.items || []).filter(
      (i) => i.renewable && (i.due_soon || i.overdue)
    ).length;

    const searchFocused =
      this.shadowRoot.activeElement && this.shadowRoot.activeElement.id === "bc-search";

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          font-family: var(--paper-font-body1_-_font-family, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
          color: var(--primary-text-color);
          --bc-radius: 16px;
          --bc-surface: var(--card-background-color, #ffffff);
          --bc-subtle: rgba(127, 127, 127, 0.08);
          --bc-border: var(--divider-color, rgba(127, 127, 127, 0.16));
          --bc-blue: #2563eb;
          --bc-red: #dc2626;
          --bc-amber: #d97706;
          --bc-green: #059669;
        }
        * { box-sizing: border-box; }
        .shell {
          max-width: 1320px;
          margin: 0 auto;
          padding: 12px 16px 28px;
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        /* Header */
        .hero {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }
        .hero-left {
          display: flex;
          align-items: center;
          gap: 12px;
        }
        .brand-mark {
          width: 42px;
          height: 42px;
          border-radius: 12px;
          background: linear-gradient(135deg, #2563eb, #4f46e5);
          color: #fff;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 4px 14px rgba(37, 99, 235, 0.28);
        }
        .hero-title-row {
          display: flex;
          align-items: baseline;
          gap: 8px;
        }
        .hero-title {
          font-size: 22px;
          font-weight: 700;
          letter-spacing: -0.02em;
          line-height: 1.15;
        }
        .hero-sub {
          font-size: 12px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          color: var(--bc-blue);
          background: rgba(37, 99, 235, 0.11);
          padding: 2px 8px;
          border-radius: 999px;
        }
        .hero-meta {
          font-size: 12.5px;
          color: var(--secondary-text-color);
          margin-top: 2px;
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .hero-meta a {
          color: var(--secondary-text-color);
          text-decoration: none;
        }
        .hero-meta a:hover { color: var(--bc-blue); text-decoration: underline; }
        .hero-actions {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .pill-btn {
          appearance: none;
          border: 1px solid var(--bc-border);
          background: var(--bc-surface);
          color: var(--primary-text-color);
          border-radius: 999px;
          padding: 7px 14px;
          font-size: 13px;
          font-weight: 500;
          display: inline-flex;
          align-items: center;
          gap: 6px;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
        }
        .pill-btn:hover {
          border-color: var(--bc-blue);
          background: rgba(37, 99, 235, 0.06);
        }
        .pill-btn:active { transform: scale(0.98); }
        .pill-btn ha-icon { --mdc-icon-size: 16px; }
        .pill-btn.primary {
          background: var(--bc-blue);
          border-color: var(--bc-blue);
          color: #fff;
        }
        .pill-btn.primary:hover { background: #1d4ed8; }
        .pill-btn:disabled { opacity: 0.55; cursor: default; }

        /* KPI Row */
        .kpi-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 12px;
        }
        @media (max-width: 720px) {
          .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        .kpi {
          appearance: none;
          font-family: inherit;
          color: var(--primary-text-color);
          background: var(--bc-surface);
          border: 1px solid var(--bc-border);
          border-radius: var(--bc-radius);
          padding: 14px 16px;
          display: flex;
          align-items: center;
          gap: 13px;
          cursor: pointer;
          text-align: left;
          transition: transform 0.14s ease, border-color 0.15s ease, box-shadow 0.15s ease;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
        }
        .kpi:hover {
          transform: translateY(-1px);
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.07);
        }
        .kpi.active { border-color: var(--bc-blue); box-shadow: 0 0 0 1px var(--bc-blue); }
        .kpi.alert-red { border-color: rgba(220, 38, 38, 0.45); background: rgba(220, 38, 38, 0.05); }
        .kpi.alert-amber { border-color: rgba(217, 119, 6, 0.45); background: rgba(217, 119, 6, 0.05); }
        .kpi.alert-green { border-color: rgba(5, 150, 105, 0.45); background: rgba(5, 150, 105, 0.06); }
        .kpi-icon {
          width: 40px;
          height: 40px;
          border-radius: 12px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .kpi-icon ha-icon { --mdc-icon-size: 20px; }
        .ic-blue { background: rgba(37, 99, 235, 0.12); color: var(--bc-blue); }
        .ic-red { background: rgba(220, 38, 38, 0.12); color: var(--bc-red); }
        .ic-amber { background: rgba(217, 119, 6, 0.14); color: var(--bc-amber); }
        .ic-green { background: rgba(5, 150, 105, 0.14); color: var(--bc-green); }
        .kpi-val {
          font-size: 24px;
          font-weight: 700;
          line-height: 1.05;
          letter-spacing: -0.02em;
          color: var(--primary-text-color);
        }
        .kpi-lbl {
          font-size: 12.5px;
          font-weight: 500;
          color: var(--secondary-text-color);
          margin-top: 2px;
        }
        .kpi-sub {
          font-size: 11px;
          color: var(--secondary-text-color);
          opacity: 0.85;
          margin-top: 1px;
        }

        /* Fines banner */
        .fines-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 11px 16px;
          border-radius: 12px;
          background: rgba(217, 119, 6, 0.10);
          border: 1px solid rgba(217, 119, 6, 0.30);
          font-size: 13px;
        }
        .fines-left {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }
        .fines-left ha-icon { color: var(--bc-amber); --mdc-icon-size: 19px; flex-shrink: 0; }
        .fines-title { font-weight: 600; }
        .fines-detail { color: var(--secondary-text-color); margin-left: 6px; }

        /* Toolbar */
        .toolbar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }
        .tabs {
          display: inline-flex;
          background: var(--bc-subtle);
          padding: 4px;
          border-radius: 12px;
          gap: 2px;
          flex-wrap: wrap;
        }
        .tab-btn {
          appearance: none;
          border: none;
          background: transparent;
          color: var(--secondary-text-color);
          font-size: 13px;
          font-weight: 600;
          padding: 6px 12px;
          border-radius: 9px;
          cursor: pointer;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .tab-btn:hover { color: var(--primary-text-color); }
        .tab-btn.active {
          background: var(--bc-surface);
          color: var(--primary-text-color);
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.10);
        }
        .toolbar-right {
          display: flex;
          align-items: center;
          gap: 8px;
          flex: 1;
          justify-content: flex-end;
          min-width: 220px;
        }
        .search-wrap {
          position: relative;
          display: flex;
          align-items: center;
          flex: 1;
          max-width: 300px;
        }
        .search-wrap ha-icon.search-ic {
          position: absolute;
          left: 11px;
          --mdc-icon-size: 16px;
          color: var(--secondary-text-color);
          pointer-events: none;
        }
        .search-wrap input {
          width: 100%;
          padding: 7px 30px 7px 34px;
          border-radius: 10px;
          border: 1px solid var(--bc-border);
          background: var(--bc-surface);
          color: var(--primary-text-color);
          font-size: 13px;
          outline: none;
          transition: border-color 0.15s ease;
        }
        .search-wrap input:focus { border-color: var(--bc-blue); }
        .clear-btn {
          position: absolute;
          right: 6px;
          border: none;
          background: transparent;
          color: var(--secondary-text-color);
          cursor: pointer;
          padding: 2px;
          display: inline-flex;
          align-items: center;
        }
        .clear-btn ha-icon { --mdc-icon-size: 15px; }

        .view-toggle {
          display: inline-flex;
          background: var(--bc-subtle);
          padding: 3px;
          border-radius: 10px;
          gap: 2px;
        }
        .view-btn {
          appearance: none;
          border: none;
          background: transparent;
          color: var(--secondary-text-color);
          padding: 5px 9px;
          border-radius: 7px;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
        }
        .view-btn ha-icon { --mdc-icon-size: 17px; }
        .view-btn.active {
          background: var(--bc-surface);
          color: var(--primary-text-color);
          box-shadow: 0 1px 2px rgba(0, 0, 0, 0.10);
        }

        /* Due-Date Groups */
        .due-group {
          margin-bottom: 18px;
        }
        .group-hdr {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 10px;
          padding: 0 2px;
        }
        .group-left {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .group-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--bc-blue);
        }
        .group-danger .group-dot { background: var(--bc-red); }
        .group-warn .group-dot { background: var(--bc-amber); }
        .group-date {
          font-size: 15px;
          font-weight: 700;
          letter-spacing: -0.01em;
        }
        .group-danger .group-date { color: var(--bc-red); }
        .group-warn .group-date { color: var(--bc-amber); }
        .group-rel {
          font-size: 12.5px;
          color: var(--secondary-text-color);
        }
        .group-count {
          font-size: 12px;
          font-weight: 600;
          color: var(--secondary-text-color);
          background: var(--bc-subtle);
          padding: 2px 9px;
          border-radius: 999px;
        }

        /* Book Card Grid */
        .book-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(305px, 1fr));
          gap: 12px;
        }
        .book-card {
          background: var(--bc-surface);
          border: 1px solid var(--bc-border);
          border-radius: 14px;
          padding: 12px;
          display: flex;
          gap: 13px;
          transition: transform 0.14s ease, box-shadow 0.16s ease, border-color 0.15s ease;
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
        }
        .book-card:hover {
          transform: translateY(-2px);
          box-shadow: 0 8px 22px rgba(0, 0, 0, 0.08);
          border-color: rgba(37, 99, 235, 0.35);
        }
        .book-card.is-overdue { border-left: 3px solid var(--bc-red); }
        .book-card.is-soon { border-left: 3px solid var(--bc-amber); }
        .book-card.is-ready { border-left: 3px solid var(--bc-green); }

        .cover-link { display: block; flex-shrink: 0; text-decoration: none; }
        .cover {
          position: relative;
          width: 58px;
          height: 86px;
          border-radius: 7px;
          overflow: hidden;
          flex-shrink: 0;
          box-shadow: 0 3px 10px rgba(0, 0, 0, 0.16);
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
          color: #fff;
          padding: 6px;
          text-align: center;
        }
        .cover-monogram { font-size: 18px; font-weight: 700; letter-spacing: 0.04em; }
        .cover-kind { font-size: 9px; opacity: 0.85; margin-top: 4px; text-transform: uppercase; letter-spacing: 0.04em; }

        .book-body {
          flex: 1;
          min-width: 0;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          gap: 6px;
        }
        .book-title {
          font-size: 14px;
          font-weight: 650;
          line-height: 1.28;
          color: var(--primary-text-color);
          text-decoration: none;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        a.book-title:hover { color: var(--bc-blue); }
        .book-author {
          font-size: 12px;
          color: var(--secondary-text-color);
          margin-top: 2px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .book-meta {
          display: flex;
          align-items: center;
          gap: 6px;
          flex-wrap: wrap;
        }
        .format-tag {
          font-size: 11px;
          font-weight: 500;
          color: var(--secondary-text-color);
          background: var(--bc-subtle);
          padding: 2px 7px;
          border-radius: 6px;
        }
        .badge {
          font-size: 11px;
          font-weight: 600;
          padding: 2px 8px;
          border-radius: 6px;
          display: inline-flex;
          align-items: center;
          gap: 4px;
        }
        .badge ha-icon { --mdc-icon-size: 13px; }
        .badge-neutral { background: rgba(37, 99, 235, 0.10); color: var(--bc-blue); }
        .badge-warn { background: rgba(217, 119, 6, 0.14); color: var(--bc-amber); }
        .badge-danger { background: rgba(220, 38, 38, 0.13); color: var(--bc-red); }
        .badge-success { background: rgba(5, 150, 105, 0.14); color: var(--bc-green); }
        .badge-info { background: rgba(37, 99, 235, 0.12); color: var(--bc-blue); }

        .book-footer {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-top: 2px;
        }
        .due-caption {
          font-size: 11.5px;
          color: var(--secondary-text-color);
          display: inline-flex;
          align-items: center;
          gap: 3px;
        }
        .due-caption ha-icon { --mdc-icon-size: 13px; }
        .renew-btn {
          appearance: none;
          border: 1px solid rgba(5, 150, 105, 0.32);
          background: rgba(5, 150, 105, 0.08);
          color: var(--bc-green);
          border-radius: 999px;
          padding: 3px 9px;
          font-size: 11.5px;
          font-weight: 600;
          display: inline-flex;
          align-items: center;
          gap: 4px;
          cursor: pointer;
          transition: background 0.15s ease;
        }
        .renew-btn:hover { background: rgba(5, 150, 105, 0.18); }
        .renew-btn:disabled { opacity: 0.6; cursor: default; }
        .renew-btn ha-icon { --mdc-icon-size: 13px; }
        .meta-pill {
          font-size: 11.5px;
          color: var(--secondary-text-color);
          display: inline-flex;
          align-items: center;
          gap: 4px;
        }
        .meta-pill ha-icon { --mdc-icon-size: 13px; }

        /* Cover Shelf Wall Mode */
        .shelf-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(126px, 1fr));
          gap: 16px 14px;
        }
        .shelf-card {
          display: flex;
          flex-direction: column;
          text-decoration: none;
          color: inherit;
          transition: transform 0.15s ease;
        }
        .shelf-card:hover { transform: translateY(-3px); }
        .shelf-cover-box {
          position: relative;
          width: 100%;
          aspect-ratio: 2 / 3;
          margin-bottom: 8px;
        }
        .cover-lg {
          width: 100%;
          height: 100%;
          border-radius: 10px;
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);
        }
        .shelf-badge {
          position: absolute;
          bottom: 7px;
          right: 7px;
          font-size: 10.5px;
          font-weight: 700;
          padding: 2px 7px;
          border-radius: 999px;
          backdrop-filter: blur(8px);
          background: rgba(15, 23, 42, 0.80);
          color: #fff;
        }
        .shelf-badge.badge-danger { background: rgba(220, 38, 38, 0.92); color: #fff; }
        .shelf-badge.badge-warn { background: rgba(217, 119, 6, 0.92); color: #fff; }
        .shelf-title {
          font-size: 12.5px;
          font-weight: 600;
          line-height: 1.25;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .shelf-author {
          font-size: 11px;
          color: var(--secondary-text-color);
          margin-top: 2px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        /* Empty State */
        .empty-state {
          background: var(--bc-surface);
          border: 1px dashed var(--bc-border);
          border-radius: var(--bc-radius);
          padding: 40px 20px;
          text-align: center;
          color: var(--secondary-text-color);
        }
        .empty-state ha-icon { --mdc-icon-size: 34px; opacity: 0.65; margin-bottom: 8px; }
        .empty-title { font-size: 15px; font-weight: 600; color: var(--primary-text-color); }
        .empty-sub { font-size: 13px; margin-top: 4px; max-width: 380px; margin-inline: auto; }

        @keyframes bc-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .spin { animation: bc-spin 0.9s linear infinite; }
      </style>

      <div class="shell">
        <header class="hero">
          <div class="hero-left">
            <div class="brand-mark"><ha-icon icon="mdi:bookshelf"></ha-icon></div>
            <div>
              <div class="hero-title-row">
                <span class="hero-title">${escapeHtml(this._config.title)}</span>
                ${this._config.subtitle ? `<span class="hero-sub">${escapeHtml(this._config.subtitle)}</span>` : ""}
              </div>
              <div class="hero-meta">
                ${syncedText ? `<span>${escapeHtml(syncedText)}</span>` : ""}
                ${nextDueStr ? `<span>Next return: ${escapeHtml(nextDueStr)}</span>` : ""}
                ${libUrl ? `<a href="${escapeHtml(libUrl)}" target="_blank" rel="noopener">Open catalog</a>` : ""}
              </div>
            </div>
          </div>
          <div class="hero-actions">
            <button class="pill-btn" data-action="refresh" ${this._refreshing ? "disabled" : ""}>
              <ha-icon icon="mdi:refresh" class="${this._refreshing ? "spin" : ""}"></ha-icon>
              <span>${this._refreshing ? "Syncing..." : "Refresh"}</span>
            </button>
            <button class="pill-btn ${dueSoonRenewable > 0 ? "primary" : ""}" data-action="renew-due-soon" ${this._renewingAll ? "disabled" : ""}>
              <ha-icon icon="mdi:autorenew" class="${this._renewingAll ? "spin" : ""}"></ha-icon>
              <span>${this._renewingAll ? "Renewing..." : dueSoonRenewable > 0 ? `Renew Due Soon (${dueSoonRenewable})` : "Renew Due Soon"}</span>
            </button>
          </div>
        </header>

        <section class="kpi-grid">
          <button class="kpi ${this._tab === "loans" ? "active" : ""}" data-action="tab" data-tab="loans">
            <div class="kpi-icon ic-blue"><ha-icon icon="mdi:book-open-page-variant"></ha-icon></div>
            <div>
              <div class="kpi-val">${loansCount}</div>
              <div class="kpi-lbl">Checked Out</div>
            </div>
          </button>
          <button class="kpi ${overdueCount > 0 ? "alert-red" : ""} ${this._tab === "overdue" ? "active" : ""}" data-action="tab" data-tab="overdue">
            <div class="kpi-icon ic-red"><ha-icon icon="mdi:alert-circle-outline"></ha-icon></div>
            <div>
              <div class="kpi-val">${overdueCount}</div>
              <div class="kpi-lbl">Overdue</div>
            </div>
          </button>
          <button class="kpi ${dueSoonCount > 0 ? "alert-amber" : ""} ${this._tab === "due_soon" ? "active" : ""}" data-action="tab" data-tab="due_soon">
            <div class="kpi-icon ic-amber"><ha-icon icon="mdi:clock-outline"></ha-icon></div>
            <div>
              <div class="kpi-val">${dueSoonCount}</div>
              <div class="kpi-lbl">Due in 3 Days</div>
            </div>
          </button>
          <button class="kpi ${readyCount > 0 ? "alert-green" : ""} ${this._tab === "holds" ? "active" : ""}" data-action="tab" data-tab="holds">
            <div class="kpi-icon ic-green"><ha-icon icon="mdi:bookmark-check-outline"></ha-icon></div>
            <div>
              <div class="kpi-val">${readyCount}</div>
              <div class="kpi-lbl">Ready for Pickup</div>
              <div class="kpi-sub">${holdsCount} total ${holdsCount === 1 ? "hold" : "holds"}</div>
            </div>
          </button>
        </section>

        ${
          showFines
            ? `<div class="fines-bar">
                 <div class="fines-left">
                   <ha-icon icon="mdi:cash-multiple"></ha-icon>
                   <div>
                     <span class="fines-title">Account Fines: $${finesVal.toFixed(2)}</span>
                     <span class="fines-detail">${escapeHtml(finesDetail)}</span>
                   </div>
                 </div>
               </div>`
            : ""
        }

        <div class="toolbar">
          <div class="tabs">
            <button class="tab-btn ${this._tab === "loans" ? "active" : ""}" data-action="tab" data-tab="loans">All Loans (${loansCount})</button>
            <button class="tab-btn ${this._tab === "due_soon" ? "active" : ""}" data-action="tab" data-tab="due_soon">Due Soon (${dueSoonCount})</button>
            <button class="tab-btn ${this._tab === "overdue" ? "active" : ""}" data-action="tab" data-tab="overdue">Overdue (${overdueCount})</button>
            <button class="tab-btn ${this._tab === "holds" ? "active" : ""}" data-action="tab" data-tab="holds">Holds (${holdsCount})</button>
          </div>
          <div class="toolbar-right">
            <div class="search-wrap">
              <ha-icon icon="mdi:magnify" class="search-ic"></ha-icon>
              <input id="bc-search" type="text" placeholder="Filter by title or author..." value="${escapeHtml(this._query)}" />
              <button id="bc-clear" class="clear-btn" data-action="clear-search" style="display:${this._query ? "inline-flex" : "none"}" title="Clear">
                <ha-icon icon="mdi:close"></ha-icon>
              </button>
            </div>
            ${
              this._tab !== "holds"
                ? `<div class="view-toggle">
                     <button class="view-btn ${this._view === "grouped" ? "active" : ""}" data-action="view" data-view="grouped" title="Grouped by due date">
                       <ha-icon icon="mdi:view-agenda-outline"></ha-icon>
                     </button>
                     <button class="view-btn ${this._view === "shelf" ? "active" : ""}" data-action="view" data-view="shelf" title="Book cover wall">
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
      "Modern interactive book wall & due-date grouped library dashboard with one-click renewals.",
    preview: false,
  });
}

console.info(
  `%c BIBLIOCOMMONS-LIBRARY-CARD %c v${CARD_VERSION} `,
  "color:#fff;background:#2563eb;font-weight:700;padding:2px 6px;border-radius:4px 0 0 4px;",
  "color:#2563eb;background:#dbeafe;font-weight:700;padding:2px 6px;border-radius:0 4px 4px 0;"
);
