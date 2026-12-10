const { getContactByEmail, getOwnerById, bookMeeting } = require('./hubspot');
const { determineSlug } = require('./routing');

/**
 * Full booking orchestration.
 * Builds a `diagnostics` object at every step so BOTH success and error
 * responses give n8n the complete picture:
 *   - Was the contact found? What data was on it?
 *   - Was an owner resolved? Who?
 *   - What routing decision was made and why?
 *   - What exact body was sent to HubSpot?
 *   - What did HubSpot respond with (raw)?
 */
async function orchestrateBooking(payload) {
  const { email } = payload;

  const diagnostics = {
    contact: null,
    owner:   null,
    routing: null,
    booking: null
  };

  // ── Step 1: Contact lookup ──────────────────────────────────────────────────
  const contactResult = await getContactByEmail(email);

  diagnostics.contact = {
    email,
    found:          contactResult.found,
    vid:            contactResult.vid,
    ownerId:        contactResult.ownerId,
    lastActivityTs: contactResult.lastActivityTs,
    createTs:       contactResult.createTs,
    lookupError:    contactResult.lookupError
  };

  // ── Step 2: Owner resolution ────────────────────────────────────────────────
  let ownerFirstName = null;

  if (contactResult.ownerId) {
    const ownerResult = await getOwnerById(contactResult.ownerId);
    ownerFirstName = ownerResult.firstName;

    diagnostics.owner = {
      ownerId:     contactResult.ownerId,
      firstName:   ownerResult.firstName,
      lastName:    ownerResult.lastName,
      email:       ownerResult.email,
      userId:      ownerResult.userId,
      lookupError: ownerResult.lookupError
    };
  } else {
    diagnostics.owner = {
      ownerId:     null,
      firstName:   null,
      lastName:    null,
      email:       null,
      userId:      null,
      lookupError: null
    };
  }

  // ── Step 3: Routing decision ────────────────────────────────────────────────
  const { slug, reason } = determineSlug(
    ownerFirstName,
    contactResult.lastActivityTs,
    contactResult.createTs
  );

  diagnostics.routing = { slug, reason };

  console.log(
    `[Booking] email="${email}" | ownerId="${contactResult.ownerId}" | ` +
    `owner="${ownerFirstName}" | slug="${slug}" | reason="${reason}"`
  );

  // ── Step 4: Book the meeting ────────────────────────────────────────────────
  try {
    const { data: meetingResponse, requestBody } = await bookMeeting(payload, slug);

    diagnostics.booking = {
      success:     true,
      requestBody,
      httpStatus:  200,
      response:    meetingResponse
    };

    return {
      success:       true,
      meetingSlug:   slug,
      routingReason: reason,
      ownerName:     ownerFirstName,
      meeting:       meetingResponse,
      diagnostics
    };

  } catch (err) {
    diagnostics.booking = {
      success:        false,
      requestBody:    err.requestBody    || null,
      httpStatus:     err.httpStatus     || null,
      hubspotBody:    err.hubspotBody    || null,
      hubspotHeaders: err.hubspotHeaders || null,
      errorMessage:   err.message
    };

    // Attach full diagnostics to the error so server.js can return everything
    err.diagnostics = diagnostics;
    throw err;
  }
}

module.exports = { orchestrateBooking };
