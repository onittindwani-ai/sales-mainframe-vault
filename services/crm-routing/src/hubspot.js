const axios = require('axios');

const HUBSPOT_BASE = 'https://api.hubapi.com';

function getHeaders() {
  return {
    Authorization: `Bearer ${process.env.HUBSPOT_ACCESS_TOKEN}`,
    'Content-Type': 'application/json'
  };
}

// HubSpot v1 API returns dates in inconsistent units:
//   createdate          → milliseconds (13 digits)
//   notes_last_updated  → seconds (10 digits)
// Normalize both to seconds for consistent date math.
function normalizeToSeconds(value) {
  if (!value || value === '') return null;
  const num = Number(value);
  if (isNaN(num) || num === 0) return null;
  return num > 9_999_999_999 ? Math.floor(num / 1000) : num;
}

// GET /contacts/v1/contact/email/{email}/profile
// Returns routing fields + full diagnostics so callers can surface errors clearly.
async function getContactByEmail(email) {
  const url = `${HUBSPOT_BASE}/contacts/v1/contact/email/${encodeURIComponent(email)}/profile`;

  try {
    const { data } = await axios.get(url, { headers: getHeaders() });
    const props = data.properties || {};

    return {
      found:          true,
      ownerId:        props.hubspot_owner_id?.value   || null,
      lastActivityTs: normalizeToSeconds(props.notes_last_updated?.value),
      createTs:       normalizeToSeconds(props.createdate?.value),
      vid:            data.vid || null,
      lookupError:    null
    };
  } catch (err) {
    const status = err.response?.status;

    if (status === 404) {
      return {
        found:          false,
        ownerId:        null,
        lastActivityTs: null,
        createTs:       null,
        vid:            null,
        lookupError:    'Contact not found in HubSpot (404) — routed to round-robin'
      };
    }

    // Any other error (401, 429, 5xx, network timeout, etc.) — surface raw detail
    return {
      found:          false,
      ownerId:        null,
      lastActivityTs: null,
      createTs:       null,
      vid:            null,
      lookupError: {
        message:        err.message,
        httpStatus:     status || null,
        hubspotMessage: err.response?.data?.message || null,
        hubspotBody:    err.response?.data          || null
      }
    };
  }
}

// GET /crm/v3/owners/{ownerId}
// Returns owner details + diagnostics.
async function getOwnerById(ownerId) {
  const url = `${HUBSPOT_BASE}/crm/v3/owners/${ownerId}`;

  try {
    const { data } = await axios.get(url, { headers: getHeaders() });
    return {
      firstName:   data.firstName   || null,
      lastName:    data.lastName    || null,
      email:       data.email       || null,
      userId:      data.userId      || null,
      lookupError: null
    };
  } catch (err) {
    return {
      firstName:   null,
      lastName:    null,
      email:       null,
      userId:      null,
      lookupError: {
        message:        err.message,
        httpStatus:     err.response?.status  || null,
        hubspotMessage: err.response?.data?.message || null,
        hubspotBody:    err.response?.data          || null
      }
    };
  }
}

// POST /scheduler/v3/meetings/meeting-links/book
// Returns the booking response.
// On failure, throws a rich error that includes the full raw HubSpot response
// AND the exact request body we sent, so callers can return everything to n8n.
async function bookMeeting(payload, slug) {
  const url = `${HUBSPOT_BASE}/scheduler/v3/meetings/meeting-links/book`;

  const requestBody = {
    slug,
    email:       payload.email,
    firstName:   payload.firstName,
    lastName:    payload.lastName,
    timezone:    payload.timezone,
    startTime:   payload.startTime,
    duration:    payload.duration,
    formFields:  payload.formFields  || [],
    guestEmails: payload.guestEmails || []
  };

  try {
    const { data } = await axios.post(url, requestBody, { headers: getHeaders() });
    return { data, requestBody };
  } catch (err) {
    const bookingError = new Error(
      err.response?.data?.message || err.message || 'HubSpot booking API failed'
    );
    bookingError.requestBody    = requestBody;
    bookingError.httpStatus     = err.response?.status       || null;
    bookingError.hubspotBody    = err.response?.data         || null;
    bookingError.hubspotHeaders = err.response?.headers      || null;
    throw bookingError;
  }
}

module.exports = { getContactByEmail, getOwnerById, bookMeeting };
