require("dotenv").config();
const express = require("express");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json());

const HUBSPOT_TOKEN = process.env.HUBSPOT_TOKEN;
const DEFAULT_TIMEZONE = process.env.DEFAULT_TIMEZONE || process.env.BUSINESS_TIMEZONE || "UTC";
const PORT = process.env.PORT || 3000;

// Rep names and HubSpot owner IDs (from /crm/v3/owners) live in routing.config.json.
// See routing.config.example.json and ROUTING.md.
function loadRoutingConfig() {
  try {
    return require("./routing.config.json");
  } catch (err) {
    if (err.code !== "MODULE_NOT_FOUND") throw err;
    return require("./routing.config.example.json");
  }
}

// Meeting slugs mapped to routing paths (see ROUTING.md)
const SLUG_ROUNDROBIN = process.env.SLUG_ROUNDROBIN || "";

// Reps with a personal meeting link. Rep N reads its slug from SLUG_REP_N.
const REPS = loadRoutingConfig().reps.map((rep, index) => ({
  ...rep,
  slug: process.env[`SLUG_REP_${index + 1}`] || "",
}));

// ─── Contact-based routing (Steps 1–3 from routing logic doc) ────────────────

/**
 * Step 1: Look up a contact by email address.
 * Returns owner ID and timestamps (normalized to seconds).
 * 404 → contact not found (route to round-robin).
 */
async function lookupContactOwner(email) {
  const url = `https://api.hubapi.com/contacts/v1/contact/email/${encodeURIComponent(email)}/profile`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${HUBSPOT_TOKEN}` },
  });

  if (response.status === 404) {
    return { found: false, ownerId: null, lastActivityTs: null, createTs: null };
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`HubSpot contact lookup failed (${response.status}): ${body}`);
  }

  const data = await response.json();
  const props = data.properties || {};

  // HubSpot v1 returns notes_last_updated in seconds, createdate in milliseconds.
  // Normalize both to seconds.
  const toSeconds = (v) => {
    if (!v) return null;
    const n = Number(v);
    return n > 9_999_999_999 ? Math.floor(n / 1000) : n;
  };

  return {
    found: true,
    vid: data.vid,
    ownerId: props.hubspot_owner_id?.value || null,
    lastActivityTs: toSeconds(props.notes_last_updated?.value),
    createTs: toSeconds(props.createdate?.value),
  };
}

/**
 * Step 2: Resolve owner first name from owner ID.
 * Uses hardcoded IDs — no API call needed, no extra scope required.
 */
function resolveOwnerFirstName(ownerId) {
  const rep = REPS.find((r) => r.ownerId === ownerId);
  return rep ? rep.name : ""; // any other owner → round-robin
}

/**
 * Step 3: Apply routing decision tree.
 * Case-insensitive "contains" match for the configured rep names.
 * Returns the correct slug string.
 */
function applyRoutingDecision(ownerFirstName, lastActivityTs, createTs) {
  const THIRTY_DAYS_S = 30 * 24 * 60 * 60;
  const THREE_DAYS_S = 3 * 24 * 60 * 60;
  const nowS = Math.floor(Date.now() / 1000);

  const name = (ownerFirstName || "").toLowerCase();
  const rep = REPS.find((r) => name.includes(r.name.toLowerCase()));

  if (!rep) return SLUG_ROUNDROBIN;

  const personalSlug = rep.slug;

  if (lastActivityTs !== null) {
    return (nowS - lastActivityTs) <= THIRTY_DAYS_S ? personalSlug : SLUG_ROUNDROBIN;
  }

  if (createTs !== null) {
    return (nowS - createTs) <= THREE_DAYS_S ? personalSlug : SLUG_ROUNDROBIN;
  }

  return SLUG_ROUNDROBIN; // no dates at all → safe fallback
}

/**
 * Resolve which slug(s) to use for a request.
 *
 * Priority:
 *   ?slug=   — explicit override (comma-separated), skips all lookups
 *   ?owner=  — manual owner name override (a configured rep name), skips HubSpot lookup
 *   ?email=  — full HubSpot contact lookup + routing decision (Steps 1–3)
 *   default  — round-robin
 */
async function resolveSlugFromRequest(req) {
  // 1. Explicit slug override
  if (req.query.slug) {
    return req.query.slug.split(",").map((s) => s.trim());
  }

  // 2. Manual owner name override (backward compat)
  if (req.query.owner) {
    const owner = req.query.owner.toLowerCase().trim();
    const rep = REPS.find((r) => owner.includes(r.name.toLowerCase()) && r.slug);
    if (rep) return [rep.slug];
    return SLUG_ROUNDROBIN ? [SLUG_ROUNDROBIN] : [];
  }

  // 3. Email-based HubSpot lookup + routing
  if (req.query.email) {
    const contact = await lookupContactOwner(req.query.email);

    if (!contact.found || !contact.ownerId) {
      return SLUG_ROUNDROBIN ? [SLUG_ROUNDROBIN] : [];
    }

    const firstName = resolveOwnerFirstName(contact.ownerId);
    const slug = applyRoutingDecision(firstName, contact.lastActivityTs, contact.createTs);
    return slug ? [slug] : [];
  }

  // 4. Default → round-robin
  return SLUG_ROUNDROBIN ? [SLUG_ROUNDROBIN] : [];
}

// ─── HubSpot API helpers ──────────────────────────────────────────────────────

/**
 * Fetch from HubSpot scheduler API.
 * endpoint: "book" | "availability-page"
 * monthOffset: 0 = current month, 1 = next month, etc.
 *
 * Strategy (confirmed working via live testing):
 *   - monthOffset=0 → use /book/{slug}            (returns current month)
 *   - monthOffset=1+ → use /availability-page/{slug}  (returns subsequent months)
 *   The /book endpoint with monthOffset>0 has a HubSpot bug returning duplicate data.
 *   The /availability-page endpoint correctly handles monthOffset for pagination.
 */
async function fetchMonthAvailability(slug, timezone, monthOffset) {
  const encodedSlug = slug
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("%2F");

  const endpoint =
    monthOffset === 0
      ? `https://api.hubapi.com/scheduler/v3/meetings/meeting-links/book/${encodedSlug}`
      : `https://api.hubapi.com/scheduler/v3/meetings/meeting-links/book/availability-page/${encodedSlug}`;

  const url = `${endpoint}?timezone=${encodeURIComponent(timezone)}&monthOffset=${monthOffset}`;

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${HUBSPOT_TOKEN}`,
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `HubSpot API error (${response.status}) for slug "${slug}", monthOffset=${monthOffset}: ${errorBody}`
    );
  }

  return response.json();
}

/**
 * Determine which monthOffsets are needed to cover today → today + days.
 * Returns array like [0, 1] or [0, 1, 2].
 */
function getRequiredMonthOffsets(days = 30) {
  const today = new Date();
  const endDate = new Date(today);
  endDate.setDate(today.getDate() + days);

  const monthDiff =
    (endDate.getFullYear() - today.getFullYear()) * 12 +
    (endDate.getMonth() - today.getMonth());

  return Array.from({ length: monthDiff + 1 }, (_, i) => i);
}

/**
 * Extract all availability slots from a HubSpot response.
 */
function extractSlots(data) {
  const byDuration = data?.linkAvailability?.linkAvailabilityByDuration || {};
  const slots = [];

  for (const [durationMs, durationData] of Object.entries(byDuration)) {
    const durationMinutes = Math.round(Number(durationMs) / 60000);
    for (const slot of durationData?.availabilities || []) {
      slots.push({
        startMs: slot.startMillisUtc,
        endMs: slot.endMillisUtc,
        startISO: new Date(slot.startMillisUtc).toISOString(),
        endISO: new Date(slot.endMillisUtc).toISOString(),
        durationMinutes,
      });
    }
  }

  return slots;
}

/**
 * Filter slots to only those within [now, now + days].
 */
function filterToWindow(slots, days = 30) {
  const now = Date.now();
  const windowEnd = now + days * 24 * 60 * 60 * 1000;
  return slots.filter((s) => s.startMs >= now && s.startMs <= windowEnd);
}

/**
 * Group slots by local date (YYYY-MM-DD) in the given timezone.
 */
function groupByDate(slots, timezone) {
  const grouped = {};

  for (const slot of slots) {
    const dateKey = new Date(slot.startMs).toLocaleDateString("en-CA", {
      timeZone: timezone,
    });

    if (!grouped[dateKey]) grouped[dateKey] = [];

    grouped[dateKey].push({
      startISO: slot.startISO,
      endISO: slot.endISO,
      startLocal: new Date(slot.startMs).toLocaleTimeString("en-US", {
        timeZone: timezone,
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      }),
      endLocal: new Date(slot.endMs).toLocaleTimeString("en-US", {
        timeZone: timezone,
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      }),
      durationMinutes: slot.durationMinutes,
    });
  }

  for (const date of Object.keys(grouped)) {
    grouped[date].sort((a, b) => (a.startISO > b.startISO ? 1 : -1));
  }

  return grouped;
}

/**
 * Core: fetch and combine full availability for a slug over a day window.
 */
async function getFullAvailability(slug, timezone, days = 30) {
  const offsets = getRequiredMonthOffsets(days);

  // Fetch all required months in parallel
  const responses = await Promise.all(
    offsets.map((offset) => fetchMonthAvailability(slug, timezone, offset))
  );

  // Flatten, deduplicate, and filter to window
  const seen = new Set();
  const allSlots = responses
    .flatMap(extractSlots)
    .filter((slot) => {
      const key = `${slot.startMs}-${slot.durationMinutes}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  const windowSlots = filterToWindow(allSlots, days);
  windowSlots.sort((a, b) => a.startMs - b.startMs);

  return {
    byDate: groupByDate(windowSlots, timezone),
    allSlots: windowSlots,
  };
}

// ─── v1 helpers (simple: no HubSpot contact/owner lookup) ───────────────────

/**
 * For v1: returns all 3 slugs by default (merged output).
 * ?slug= override still works for manual single/multi slug.
 */
function resolveSlugSimple(req) {
  if (req.query.slug) return req.query.slug.split(",").map((s) => s.trim());
  return [SLUG_ROUNDROBIN, ...REPS.map((r) => r.slug)].filter(Boolean);
}

/**
 * Merge availability results from multiple slugs into one unified object.
 * Deduplicates by startMs+duration, sorts chronologically, re-groups by date.
 */
function mergeAvailabilities(results, timezone) {
  const seen = new Set();
  const allSlots = results
    .flatMap(({ availability }) => availability.allSlots)
    .filter((slot) => {
      const key = `${slot.startMs}-${slot.durationMinutes}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.startMs - b.startMs);

  return { allSlots, byDate: groupByDate(allSlots, timezone) };
}

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

/**
 * GET /availability
 *
 * Query params:
 *   slug      - Meeting slug (overrides .env). Comma-separated for multiple.
 *   timezone  - IANA timezone (default: DEFAULT_TIMEZONE env var)
 *   days      - Days ahead to fetch (default: 30, max: 90)
 *   format    - "grouped" | "flat" | "both" (default: "grouped")
 *
 * Example:
 *   GET /availability
 *   GET /availability?timezone={BUSINESS_TIMEZONE}&days=30&format=grouped
 *   GET /availability?slug={BOOKING_SLUG_ROUND_ROBIN}
 */
app.get(["/availability", "/v2/availability"], async (req, res) => {
  try {
    if (!HUBSPOT_TOKEN) {
      return res.status(500).json({ error: "HUBSPOT_TOKEN is not set." });
    }

    const timezone = req.query.timezone || DEFAULT_TIMEZONE;
    const days = Math.min(parseInt(req.query.days) || 30, 90);
    const format = req.query.format || "grouped";

    const slugs = await resolveSlugFromRequest(req);

    if (slugs.length === 0) {
      return res.status(400).json({
        error: "No meeting slug. Pass ?slug= or set MEETING_SLUGS in .env",
      });
    }

    const windowStart = new Date().toISOString();
    const windowEnd = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

    const results = await Promise.all(
      slugs.map(async (slug) => ({
        slug,
        availability: await getFullAvailability(slug, timezone, days),
      }))
    );

    const buildPayload = (availability) => {
      const totalSlots = availability.allSlots.length;
      const availableDays = Object.keys(availability.byDate).length;
      const base = { totalSlots, availableDays };
      if (format === "flat") return { ...base, slots: availability.allSlots };
      if (format === "both") return { ...base, byDate: availability.byDate, slots: availability.allSlots };
      return { ...base, byDate: availability.byDate };
    };

    const response = {
      meta: { queriedAt: new Date().toISOString(), timezone, windowDays: days, windowStart, windowEnd, slugs },
    };

    if (slugs.length === 1) {
      Object.assign(response, buildPayload(results[0].availability));
    } else {
      response.bySlug = Object.fromEntries(
        results.map(({ slug, availability }) => [slug, buildPayload(availability)])
      );
    }

    res.json(response);
  } catch (err) {
    console.error("[/availability]", err.message);
    res.status(500).json({ error: err.message, timestamp: new Date().toISOString() });
  }
});

/**
 * GET /availability/summary
 *
 * Compact view for AI callers: which days have openings + how many slots.
 * Same query params as /availability.
 *
 * Example response entry:
 *   { date: "2030-01-01", dayLabel: "Tuesday, January 1", slotCount: 14, firstSlot: "07:00 AM", lastSlot: "06:00 PM" }
 */
app.get(["/availability/summary", "/v2/availability/summary"], async (req, res) => {
  try {
    if (!HUBSPOT_TOKEN) {
      return res.status(500).json({ error: "HUBSPOT_TOKEN is not set." });
    }

    const timezone = req.query.timezone || DEFAULT_TIMEZONE;
    const days = Math.min(parseInt(req.query.days) || 30, 90);

    const slugs = await resolveSlugFromRequest(req);

    if (slugs.length === 0) {
      return res.status(400).json({
        error: "No meeting slug. Pass ?slug= or set MEETING_SLUGS in .env",
      });
    }

    const results = await Promise.all(
      slugs.map(async (slug) => ({
        slug,
        availability: await getFullAvailability(slug, timezone, days),
      }))
    );

    const buildSummary = (availability) => {
      const days = Object.entries(availability.byDate)
        .sort(([a], [b]) => (a > b ? 1 : -1))
        .map(([date, slots]) => ({
          date,
          dayLabel: new Date(date + "T12:00:00").toLocaleDateString("en-US", {
            weekday: "long",
            month: "long",
            day: "numeric",
          }),
          slotCount: slots.length,
          firstSlot: slots[0]?.startLocal,
          lastSlot: slots[slots.length - 1]?.startLocal,
        }));
      return {
        totalSlots: availability.allSlots.length,
        totalAvailableDays: days.length,
        availableDays: days,
      };
    };

    const response = {
      meta: { queriedAt: new Date().toISOString(), timezone, windowDays: days, slugs },
    };

    if (slugs.length === 1) {
      Object.assign(response, buildSummary(results[0].availability));
    } else {
      response.bySlug = Object.fromEntries(
        results.map(({ slug, availability }) => [slug, buildSummary(availability)])
      );
    }

    res.json(response);
  } catch (err) {
    console.error("[/availability/summary]", err.message);
    res.status(500).json({ error: err.message, timestamp: new Date().toISOString() });
  }
});

// ─── Readable format helpers ─────────────────────────────────────────────────

const HOUR_WORDS = {
  0: "Twelve", 1: "One", 2: "Two", 3: "Three",
  4: "Four", 5: "Five", 6: "Six", 7: "Seven",
  8: "Eight", 9: "Nine", 10: "Ten", 11: "Eleven",
  12: "Twelve", 13: "One", 14: "Two", 15: "Three",
  16: "Four", 17: "Five", 18: "Six", 19: "Seven",
  20: "Eight", 21: "Nine", 22: "Ten", 23: "Eleven",
};

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Convert a slot's startMs into a spoken time word.
 * e.g. 7:00 AM → "Seven AM", 7:30 AM → "Seven Thirty AM", 3:30 PM → "Three Thirty PM"
 */
function slotToTimeWord(startMs, timezone) {
  const date = new Date(startMs);

  const hour24 = parseInt(
    date.toLocaleString("en-US", { timeZone: timezone, hour: "numeric", hour12: false })
  );
  const minute = parseInt(
    date.toLocaleString("en-US", { timeZone: timezone, minute: "numeric" })
  );

  const period = hour24 < 12 ? "AM" : "PM";
  const hourWord = HOUR_WORDS[hour24];

  if (minute === 0) return `${hourWord} ${period}`;
  if (minute === 30) return `${hourWord} Thirty ${period}`;
  return `${hourWord} ${minute} ${period}`;
}

/**
 * Convert availability byDate map into the readable_schedule string.
 * Every slot from HubSpot is included exactly as-is — nothing added, nothing removed.
 */
function buildReadableSchedule(byDate, timezone) {
  const lines = Object.entries(byDate)
    .sort(([a], [b]) => (a > b ? 1 : -1))
    .map(([date, slots]) => {
      const timeWords = slots.map((slot) => slotToTimeWord(slot.startISO ? new Date(slot.startISO).getTime() : slot.startMs, timezone));

      const dayIndex = new Date(date + "T12:00:00").getDay();
      const dayLabel = `${date} (${DAY_NAMES[dayIndex]})`;

      return `${dayLabel}: ${timeWords.join(", ")}`;
    });

  return lines.join("\n\n");
}

/**
 * GET /availability/readable
 *
 * Returns availability in the human-readable word format, ideal for AI prompts.
 * Same query params as /availability.
 *
 * Response: [{ "readable_schedule": "2026-03-26 (Thursday): Seven AM, Eight AM, ..." }]
 */
app.get(["/availability/readable", "/v2/availability/readable"], async (req, res) => {
  try {
    if (!HUBSPOT_TOKEN) {
      return res.status(500).json({ error: "HUBSPOT_TOKEN is not set." });
    }

    const timezone = req.query.timezone || DEFAULT_TIMEZONE;
    const days = Math.min(parseInt(req.query.days) || 30, 90);

    const slugs = await resolveSlugFromRequest(req);

    if (slugs.length === 0) {
      return res.status(400).json({
        error: "No meeting slug. Pass ?slug= or set MEETING_SLUGS in .env",
      });
    }

    const results = await Promise.all(
      slugs.map(async (slug) => ({
        slug,
        availability: await getFullAvailability(slug, timezone, days),
      }))
    );

    if (slugs.length === 1) {
      const schedule = buildReadableSchedule(results[0].availability.byDate, timezone);
      return res.json([{ readable_schedule: schedule }]);
    }

    // Multiple slugs — one entry per slug
    const output = results.map(({ slug, availability }) => ({
      slug,
      readable_schedule: buildReadableSchedule(availability.byDate, timezone),
    }));

    res.json(output);
  } catch (err) {
    console.error("[/availability/readable]", err.message);
    res.status(500).json({ error: err.message, timestamp: new Date().toISOString() });
  }
});

// ─── v1 Routes (simple: slug-based only, no contact/owner lookup) ────────────

app.get("/v1/availability", async (req, res) => {
  try {
    if (!HUBSPOT_TOKEN) return res.status(500).json({ error: "HUBSPOT_TOKEN is not set." });
    const timezone = req.query.timezone || DEFAULT_TIMEZONE;
    const days = Math.min(parseInt(req.query.days) || 30, 90);
    const format = req.query.format || "grouped";
    const slugs = resolveSlugSimple(req);
    if (slugs.length === 0) return res.status(400).json({ error: "No meeting slug. Set SLUG_ROUNDROBIN/SLUG_REP_1/SLUG_REP_2 in env." });
    const windowStart = new Date().toISOString();
    const windowEnd = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    const results = await Promise.all(slugs.map(async (slug) => ({ slug, availability: await getFullAvailability(slug, timezone, days) })));
    const merged = mergeAvailabilities(results, timezone);
    const base = { totalSlots: merged.allSlots.length, availableDays: Object.keys(merged.byDate).length };
    let payload;
    if (format === "flat") payload = { ...base, slots: merged.allSlots };
    else if (format === "both") payload = { ...base, byDate: merged.byDate, slots: merged.allSlots };
    else payload = { ...base, byDate: merged.byDate };
    res.json({ meta: { queriedAt: new Date().toISOString(), timezone, windowDays: days, windowStart, windowEnd, slugs }, ...payload });
  } catch (err) {
    console.error("[/v1/availability]", err.message);
    res.status(500).json({ error: err.message, timestamp: new Date().toISOString() });
  }
});

app.get("/v1/availability/summary", async (req, res) => {
  try {
    if (!HUBSPOT_TOKEN) return res.status(500).json({ error: "HUBSPOT_TOKEN is not set." });
    const timezone = req.query.timezone || DEFAULT_TIMEZONE;
    const days = Math.min(parseInt(req.query.days) || 30, 90);
    const slugs = resolveSlugSimple(req);
    if (slugs.length === 0) return res.status(400).json({ error: "No meeting slug. Set SLUG_ROUNDROBIN/SLUG_REP_1/SLUG_REP_2 in env." });
    const results = await Promise.all(slugs.map(async (slug) => ({ slug, availability: await getFullAvailability(slug, timezone, days) })));
    const merged = mergeAvailabilities(results, timezone);
    const availableDays = Object.entries(merged.byDate).sort(([a], [b]) => (a > b ? 1 : -1)).map(([date, slots]) => ({
      date,
      dayLabel: new Date(date + "T12:00:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }),
      slotCount: slots.length,
      firstSlot: slots[0]?.startLocal,
      lastSlot: slots[slots.length - 1]?.startLocal,
    }));
    res.json({
      meta: { queriedAt: new Date().toISOString(), timezone, windowDays: days, slugs },
      totalSlots: merged.allSlots.length,
      totalAvailableDays: availableDays.length,
      availableDays,
    });
  } catch (err) {
    console.error("[/v1/availability/summary]", err.message);
    res.status(500).json({ error: err.message, timestamp: new Date().toISOString() });
  }
});

app.get("/v1/availability/readable", async (req, res) => {
  try {
    if (!HUBSPOT_TOKEN) return res.status(500).json({ error: "HUBSPOT_TOKEN is not set." });
    const timezone = req.query.timezone || DEFAULT_TIMEZONE;
    const days = Math.min(parseInt(req.query.days) || 30, 90);
    const slugs = resolveSlugSimple(req);
    if (slugs.length === 0) return res.status(400).json({ error: "No meeting slug. Set SLUG_ROUNDROBIN/SLUG_REP_1/SLUG_REP_2 in env." });
    const results = await Promise.all(slugs.map(async (slug) => ({ slug, availability: await getFullAvailability(slug, timezone, days) })));
    const merged = mergeAvailabilities(results, timezone);
    res.json([{ readable_schedule: buildReadableSchedule(merged.byDate, timezone) }]);
  } catch (err) {
    console.error("[/v1/availability/readable]", err.message);
    res.status(500).json({ error: err.message, timestamp: new Date().toISOString() });
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────

// Export for Vercel (serverless). When run directly, start the local server.
module.exports = app;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`\n✓ {BUSINESS_NAME} Availability Server — port ${PORT}`);
    console.log(`  GET /health`);
    console.log(`  GET /availability`);
    console.log(`  GET /availability/summary`);
    console.log(`  GET /availability/readable`);
    console.log(`\n  Default timezone:  ${DEFAULT_TIMEZONE}`);
    console.log(`  Round-robin slug:  ${SLUG_ROUNDROBIN || "(not set)"}`);
    REPS.forEach((rep) => console.log(`  ${rep.name} slug:  ${rep.slug || "(not set)"}`));
    console.log();
  });
}
