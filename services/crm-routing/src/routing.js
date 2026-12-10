// Rep names and meeting slugs live in ../routing.config.json.
// See routing.config.example.json.
// Use the HubSpot-internal slug, not the custom domain URL.
function loadRoutingConfig() {
  try {
    return require('../routing.config.json');
  } catch (err) {
    if (err.code !== 'MODULE_NOT_FOUND') throw err;
    return require('../routing.config.example.json');
  }
}

const { roundRobinSlug, reps } = loadRoutingConfig();
const SLUGS = { roundRobin: roundRobinSlug };
const REP_NAMES = reps.map((rep) => rep.name).join(' or ');

const THIRTY_DAYS_IN_SECONDS = 30 * 24 * 60 * 60;
const THREE_DAYS_IN_SECONDS  = 3  * 24 * 60 * 60;

function secondsSinceEpoch() {
  return Math.floor(Date.now() / 1000);
}

function elapsedDays(timestampSeconds) {
  return (secondsSinceEpoch() - timestampSeconds) / 86400;
}

/**
 * Pure routing function — no API calls, no side effects.
 * Determines the correct HubSpot meeting slug based on the rep routing rules.
 *
 * Owner name matching uses CONTAINS + case-insensitive (not strict equals)
 * to tolerate any HubSpot formatting quirks.
 *
 * @param {string|null} ownerFirstName - From HubSpot owner lookup
 * @param {number|null} lastActivityTs - Unix seconds (notes_last_updated), or null if unknown
 * @param {number|null} createTs       - Unix seconds (createdate), or null if unknown
 * @returns {{ slug: string, reason: string }}
 */
function determineSlug(ownerFirstName, lastActivityTs, createTs) {
  // ── Rule 1: No contact owner ─────────────────────────────────────────────
  if (!ownerFirstName) {
    return {
      slug:   SLUGS.roundRobin,
      reason: 'No owner → round-robin'
    };
  }

  const nameLower = ownerFirstName.toLowerCase();
  const rep       = reps.find((r) => nameLower.includes(r.name.toLowerCase()));

  // ── Rule 2: Owner exists but is not a configured rep ──────────────────────
  if (!rep) {
    return {
      slug:   SLUGS.roundRobin,
      reason: `Owner "${ownerFirstName}" is not ${REP_NAMES} → round-robin`
    };
  }

  const personalSlug = rep.slug;
  const ownerLabel   = rep.name;

  // ── Rule 3A: Last Activity Date is KNOWN ─────────────────────────────────
  if (lastActivityTs) {
    const days = elapsedDays(lastActivityTs);

    if (days <= 30) {
      return {
        slug:   personalSlug,
        reason: `Owner is ${ownerLabel}, last activity ${days.toFixed(1)} days ago (≤30 days) → personal link`
      };
    }

    return {
      slug:   SLUGS.roundRobin,
      reason: `Owner is ${ownerLabel}, last activity ${days.toFixed(1)} days ago (>30 days) → round-robin`
    };
  }

  // ── Rule 3B: Last Activity Date UNKNOWN — fall back to Contact Create Date ─
  if (createTs) {
    const days = elapsedDays(createTs);

    if (days <= 3) {
      return {
        slug:   personalSlug,
        reason: `Owner is ${ownerLabel}, no activity, contact created ${days.toFixed(1)} days ago (≤3 days) → personal link`
      };
    }

    return {
      slug:   SLUGS.roundRobin,
      reason: `Owner is ${ownerLabel}, no activity, contact created ${days.toFixed(1)} days ago (>3 days) → round-robin`
    };
  }

  // ── Rule 4: No dates at all — safe fallback ───────────────────────────────
  return {
    slug:   SLUGS.roundRobin,
    reason: `Owner is ${ownerLabel}, no dates available → round-robin fallback`
  };
}

module.exports = { determineSlug };
