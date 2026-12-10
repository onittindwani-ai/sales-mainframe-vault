import { supabase } from '../db/client';
import type { Lead } from '../db/leads';
import {
  pollHubSpotForBooking,
  handleBookingViaLink,
  sendBookingFollowUp,
  deactivateBookingFollowUps,
} from '../services/booking-link-tracker';
import { isWithinSmsWindow, localTimeLabel } from '../utils/sms-window';
import { logger } from '../utils/logger';

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

// ─── Timing constants ─────────────────────────────────────────────────────────

const POLL_WINDOW_MIN_MS  = 25 * 60 * 1000;       // 25 min - earliest we poll HubSpot
const FOLLOWUP_1_MS       = 45 * 60 * 1000;       // 45 min
const FOLLOWUP_2_MS       = 4  * 60 * 60 * 1000;  // 4 hours
const FOLLOWUP_3_MS       = 24 * 60 * 60 * 1000;  // 24 hours
const MAX_LEAD_AGE_MS     = 48 * 60 * 60 * 1000;  // ignore leads older than 48 h

// ─── Per-lead processor ───────────────────────────────────────────────────────

async function processOneBookingLead(lead: Lead): Promise<void> {
  if (!lead.booking_link_sent_at) return;

  const now      = Date.now();
  const sentAt   = new Date(lead.booking_link_sent_at).getTime();
  const elapsed  = now - sentAt;

  // ── Step 1: One-time HubSpot poll at the ~30-min window ──────────────────────
  if (!lead.hubspot_poll_done) {
    if (elapsed < POLL_WINDOW_MIN_MS) {
      // Too early - cron will pick it up next tick
      return;
    }

    // Optimistically mark poll done before calling HubSpot (prevents double-poll
    // if two cron instances run concurrently)
    await supabase
      .from('leads')
      .update({ hubspot_poll_done: true })
      .eq('id', lead.id);

    if (lead.hubspot_contact_vid && lead.booking_link_sent_at) {
      const pollResult = await pollHubSpotForBooking(
        lead.hubspot_contact_vid,
        lead.booking_link_sent_at,
      );

      if (pollResult.found) {
        await handleBookingViaLink(lead, pollResult);
        logger.info('processOneBookingLead: booking confirmed via link', { leadId: lead.id });
        return;
      }
    }

    // No booking yet - fall through to follow-up cadence on the next tick
    return;
  }

  // ── Step 2: Follow-up cadence (only after poll has run) ───────────────────────
  const followUpCount = lead.booking_follow_up_count ?? 0;

  if (followUpCount === 0 && elapsed >= FOLLOWUP_1_MS) {
    await sendBookingFollowUp(lead, 1);
  } else if (followUpCount === 1 && elapsed >= FOLLOWUP_2_MS) {
    await sendBookingFollowUp(lead, 2);
  } else if (followUpCount === 2 && elapsed >= FOLLOWUP_3_MS) {
    await sendBookingFollowUp(lead, 3);
    // After follow-up #3 deactivate - lead re-enters the normal outreach cadence
    await deactivateBookingFollowUps(lead.id);
    logger.info('processOneBookingLead: all 3 follow-ups sent, deactivating', {
      leadId: lead.id,
    });
  }
}

// ─── Main export ──────────────────────────────────────────────────────────────

export async function runBookingFollowup(): Promise<void> {
  if (!isWithinSmsWindow()) {
    logger.debug('runBookingFollowup: outside outreach window, skipping', { businessTime: localTimeLabel() });
    return;
  }

  logger.info('runBookingFollowup: tick started');

  const cutoffAt = new Date(Date.now() - MAX_LEAD_AGE_MS).toISOString();

  const { data, error } = await supabase
    .from('leads')
    .select(
      'id, contact_name, email, phone, company_name, hubspot_contact_vid, ' +
      'booking_link_sent, booking_link_sent_at, booking_follow_up_count, ' +
      'booking_last_follow_up_at, hubspot_poll_done, booking_deactivated, ' +
      'booking_link_channel, appointment_noshow_followup_sequence_active, ' +
      'appointment_booked_for',
    )
    .eq('booking_link_sent', true)
    .eq('booking_deactivated', false)
    .is('appointment_booked_for', null)
    .or('chatback_followup_active.is.null,chatback_followup_active.eq.false')
    .lt('booking_follow_up_count', 3)
    .gte('booking_link_sent_at', cutoffAt)
    .limit(20);

  if (error) {
    logger.error('runBookingFollowup: query failed', { error });
    return;
  }

  const leads = (data as unknown as Lead[]) ?? [];
  logger.info('runBookingFollowup: leads to process', { count: leads.length });

  for (const lead of leads) {
    try {
      await processOneBookingLead(lead);
    } catch (err: unknown) {
      logger.error('runBookingFollowup: processOneBookingLead failed', {
        leadId: lead.id,
        error: getErrorMessage(err),
      });
    }
  }

  logger.info('runBookingFollowup: tick complete');
}
