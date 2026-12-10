import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';

const CAL_COM_API_BASE = 'https://api.cal.com/v2';
const CAL_COM_BOOKINGS_API_VERSION = '2026-02-25';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function checkAdminSecret(req: Request, res: Response): boolean {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) {
    res.status(500).json({ success: false, error: 'ADMIN_SECRET not configured on server' });
    return false;
  }
  if (req.headers['x-admin-secret'] !== secret) {
    res.status(401).json({ success: false, error: 'Unauthorized' });
    return false;
  }
  return true;
}

// ── Cal.com: cancel booking by UID, or by attendee email lookup ───────────────

async function cancelCalComBooking(
  bookingUid: string | null | undefined,
  attendeeEmail: string,
  calApiKey: string,
  leadId: string,
): Promise<{ cancelled: boolean; uid: string | null; method: string }> {
  // Primary: cancel by stored UID
  if (bookingUid) {
    try {
      await axios.post(
        `${CAL_COM_API_BASE}/bookings/${bookingUid}/cancel`,
        { cancellationReason: 'Test booking cleanup' },
        {
          headers: {
            'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
            Authorization: `Bearer ${calApiKey}`,
            'Content-Type': 'application/json',
          },
          timeout: 15000,
          validateStatus: () => true,
        },
      );
      logger.info('cancel-test-booking:cal-com:cancelled-by-uid', { leadId, bookingUid });
      return { cancelled: true, uid: bookingUid, method: 'uid' };
    } catch (err) {
      logger.warn('cancel-test-booking:cal-com:cancel-by-uid-failed', { leadId, bookingUid, error: getErrorMessage(err) });
    }
  }

  // Fallback: look up upcoming bookings by attendee email
  try {
    const listResp = await axios.get(`${CAL_COM_API_BASE}/bookings`, {
      params: { attendeeEmail, take: 10 },
      headers: {
        'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
        Authorization: `Bearer ${calApiKey}`,
      },
      timeout: 10000,
    });

    const bookings = (
      (listResp.data as { data?: Array<{ uid?: string; status?: string }> })?.data ?? []
    ).filter(b => b.status === 'upcoming' || b.status === 'accepted');

    if (bookings.length === 0) {
      logger.info('cancel-test-booking:cal-com:no-upcoming-by-email', { leadId, attendeeEmail });
      return { cancelled: false, uid: null, method: 'email-lookup' };
    }

    let cancelledCount = 0;
    let lastUid: string | null = null;

    for (const booking of bookings) {
      if (!booking.uid) continue;
      try {
        await axios.post(
          `${CAL_COM_API_BASE}/bookings/${booking.uid}/cancel`,
          { cancellationReason: 'Test booking cleanup' },
          {
            headers: {
              'cal-api-version': CAL_COM_BOOKINGS_API_VERSION,
              Authorization: `Bearer ${calApiKey}`,
              'Content-Type': 'application/json',
            },
            timeout: 15000,
            validateStatus: () => true,
          },
        );
        cancelledCount++;
        lastUid = booking.uid;
        logger.info('cancel-test-booking:cal-com:cancelled-by-email-lookup', { leadId, uid: booking.uid });
      } catch (err) {
        logger.warn('cancel-test-booking:cal-com:cancel-email-item-failed', { leadId, uid: booking.uid, error: getErrorMessage(err) });
      }
    }

    return { cancelled: cancelledCount > 0, uid: lastUid, method: `email-lookup (${cancelledCount}/${bookings.length} cancelled)` };
  } catch (err) {
    logger.warn('cancel-test-booking:cal-com:email-lookup-failed', { leadId, attendeeEmail, error: getErrorMessage(err) });
    return { cancelled: false, uid: null, method: 'email-lookup-error' };
  }
}

// ── HubSpot: delete ALL future meetings for a contact ────────────────────────

async function deleteAllFutureHubSpotMeetings(
  hubspotVid: string,
  hubspotToken: string,
  leadId: string,
): Promise<{ deleted: number; skipped_past: number; failed: number }> {
  const nowMs = Date.now();
  let deleted = 0;
  let skipped_past = 0;
  let failed = 0;

  let meetingIds: string[];
  try {
    const assocResp = await axios.get(
      `https://api.hubapi.com/crm/v3/objects/contacts/${hubspotVid}/associations/meetings`,
      { headers: { Authorization: `Bearer ${hubspotToken}` }, timeout: 10000 },
    );
    meetingIds = (
      (assocResp.data as { results?: Array<{ id?: string }> })?.results ?? []
    ).map(r => r.id ?? '').filter(id => id.length > 0);
  } catch (err) {
    logger.warn('cancel-test-booking:hubspot:associations-fetch-failed', { leadId, hubspotVid, error: getErrorMessage(err) });
    return { deleted: 0, skipped_past: 0, failed: 1 };
  }

  if (meetingIds.length === 0) {
    logger.info('cancel-test-booking:hubspot:no-meetings-found', { leadId, hubspotVid });
    return { deleted: 0, skipped_past: 0, failed: 0 };
  }

  await Promise.all(
    meetingIds.map(async (meetingId) => {
      try {
        const meetingResp = await axios.get(
          `https://api.hubapi.com/crm/v3/objects/meetings/${meetingId}?properties=hs_meeting_start_time`,
          { headers: { Authorization: `Bearer ${hubspotToken}` }, timeout: 10000, validateStatus: () => true },
        );
        const startTimeStr = (
          meetingResp.data as { properties?: { hs_meeting_start_time?: string } }
        )?.properties?.hs_meeting_start_time;
        const startMs = startTimeStr ? new Date(startTimeStr).getTime() : 0;

        if (startMs > 0 && startMs <= nowMs) {
          skipped_past++;
          logger.info('cancel-test-booking:hubspot:skipping-past-meeting', { leadId, meetingId, startTimeStr });
          return;
        }

        await axios.delete(
          `https://api.hubapi.com/crm/v3/objects/meetings/${meetingId}`,
          { headers: { Authorization: `Bearer ${hubspotToken}` }, timeout: 10000 },
        );
        deleted++;
        logger.info('cancel-test-booking:hubspot:deleted-meeting', { leadId, meetingId, startTimeStr });
      } catch (err) {
        failed++;
        logger.warn('cancel-test-booking:hubspot:delete-meeting-failed', { leadId, meetingId, error: getErrorMessage(err) });
      }
    }),
  );

  logger.info('cancel-test-booking:hubspot:complete', { leadId, hubspotVid, deleted, skipped_past, failed });
  return { deleted, skipped_past, failed };
}

// ── Route handler ─────────────────────────────────────────────────────────────

export async function cancelTestBooking(req: Request, res: Response): Promise<void> {
  if (!checkAdminSecret(req, res)) return;

  const body = req.body as Record<string, unknown>;
  const email = String(body['email'] ?? '').trim().toLowerCase();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ success: false, error: 'A valid "email" field is required.' });
    return;
  }

  logger.info('cancel-test-booking:request', { email });

  const calApiKey = process.env.CAL_COM_API_KEY ?? '';
  const hubspotToken = process.env.HUBSPOT_ACCESS_TOKEN ?? '';

  if (!calApiKey) {
    res.status(500).json({ success: false, error: 'CAL_COM_API_KEY not configured on server' });
    return;
  }

  try {
    // ── 1. Lead lookup ──────────────────────────────────────────────────────────
    const { data: lead, error: lookupErr } = await supabase
      .from('leads')
      .select('id, email, contact_name, cal_com_booking_uid, hubspot_contact_vid, appointment_booked_for, outreach_status')
      .eq('email', email)
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (lookupErr || !lead) {
      logger.warn('cancel-test-booking:lead-not-found', { email });
      res.status(404).json({ success: false, error: `No lead found with email: ${email}` });
      return;
    }

    const leadId: string = (lead as { id: string }).id;
    const bookingUid: string | null = (lead as { cal_com_booking_uid?: string | null }).cal_com_booking_uid ?? null;
    const hubspotVid: string | null = (lead as { hubspot_contact_vid?: string | null }).hubspot_contact_vid ?? null;
    const appointmentBookedFor: string | null = (lead as { appointment_booked_for?: string | null }).appointment_booked_for ?? null;

    logger.info('cancel-test-booking:lead-found', {
      leadId,
      appointmentBookedFor,
      hasCalUid: !!bookingUid,
      hasHubspotVid: !!hubspotVid,
    });

    // ── 2. Cancel Cal.com booking ───────────────────────────────────────────────
    const calResult = await cancelCalComBooking(bookingUid, email, calApiKey, leadId);

    // ── 3. Delete future HubSpot meetings ──────────────────────────────────────
    let hubspotResult = { deleted: 0, skipped_past: 0, failed: 0 };
    if (hubspotVid && hubspotToken) {
      hubspotResult = await deleteAllFutureHubSpotMeetings(hubspotVid, hubspotToken, leadId);
    } else {
      logger.info('cancel-test-booking:hubspot:skipped', {
        leadId,
        reason: !hubspotVid ? 'no hubspot_contact_vid' : 'no HUBSPOT_ACCESS_TOKEN',
      });
    }

    // ── 4. Clear all appointment fields in DB ───────────────────────────────────
    const { error: dbErr } = await supabase.from('leads').update({
      appointment_booked_for:                      null,
      appointment_booked_for_hubspot_tz:           null,
      hubspot_meeting_link:                        null,
      hubspot_meeting_id:                          null,
      cal_com_booking_uid:                         null,
      hubspot_meeting_calendar_event_id:           null,
      appointment_booked_email_to_send_invites_to: null,
      appointment_noshow_followup_sequence_active: false,
      outreach_status:                             'active',
    }).eq('id', leadId);

    if (dbErr) {
      logger.error('cancel-test-booking:db-update-failed', { leadId, error: dbErr.message });
      res.status(500).json({ success: false, error: `DB update failed: ${dbErr.message}` });
      return;
    }

    logger.info('cancel-test-booking:db-cleared', { leadId });

    const result = {
      success: true,
      email,
      lead_id: leadId,
      appointment_that_was_cleared: appointmentBookedFor ?? 'none',
      cal_com: {
        cancelled: calResult.cancelled,
        uid: calResult.uid,
        method: calResult.method,
      },
      hubspot: hubspotResult,
      db: {
        appointment_fields_cleared: true,
        outreach_status_reset_to: 'active',
      },
    };

    logger.info('cancel-test-booking:success', result);
    res.json(result);

  } catch (err) {
    logger.error('cancel-test-booking:fatal', { email, error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: getErrorMessage(err) });
  }
}
