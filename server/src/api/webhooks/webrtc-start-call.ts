import { Request, Response } from 'express';
import axios from 'axios';
import { supabase } from '../../db/client';
import { logger } from '../../utils/logger';
import { gatherLeadContext } from '../../services/hubspot-context';
import { getContactByEmail, type HubSpotContact } from '../../services/hubspot';
import type { Lead } from '../../db/leads';
import { AI_DISCLOSURE } from '../../config/business';

const ULTRAVOX_API_KEY = process.env.ULTRAVOX_API_KEY ?? '';
const ULTRAVOX_VOICE_ID = process.env.ULTRAVOX_VOICE_ID ?? '';
const AGENT_IDS = {
  mql:         process.env.ULTRAVOX_AGENT_ID ?? '',
  closed_lost: process.env.CLOSED_LOST_ULTRAVOX_AGENT_ID ?? '',
};
type CallerType = keyof typeof AGENT_IDS;
const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || 'America/New_York';
const REP_NAME = process.env.REP_NAME || 'Ava';
const DEFAULT_LEAD_SEGMENT = process.env.DEFAULT_LEAD_SEGMENT || 'general';

function formatDateLocal(): string {
  return new Date().toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE,
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });
}

function formatTimeLocal(): string {
  return new Date().toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE, hour: 'numeric', minute: '2-digit', hour12: true,
  });
}

function formatDayLocal(): string {
  return new Date().toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, weekday: 'long' });
}

function getTimeGreetingLocal(): string {
  const hour = parseInt(
    new Date().toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, hour: 'numeric', hour12: false }),
    10,
  );
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function getTwoWorkingDaysLocal(): string {
  const now = new Date();
  let count = 0;
  const d = new Date(now);
  while (count < 2) {
    d.setDate(d.getDate() + 1);
    const day = d.toLocaleString('en-US', { timeZone: BUSINESS_TIMEZONE, weekday: 'long' });
    if (day !== 'Saturday' && day !== 'Sunday') count++;
  }
  return d.toLocaleString('en-US', {
    timeZone: BUSINESS_TIMEZONE, weekday: 'long', month: 'long', day: 'numeric',
  });
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function handleWebRtcStartCall(req: Request, res: Response): Promise<void> {
  const body = req.body as Record<string, unknown>;
  const firstName      = String(body['first_name']      ?? '').trim();
  const lastName       = String(body['last_name']       ?? '').trim();
  const email          = String(body['email']           ?? '').trim().toLowerCase();
  const phone          = String(body['phone']           ?? '').trim();
  const companyName    = String(body['company_name']    ?? '').trim();
  const rawCallerType  = String(body['caller_type']     ?? 'mql').trim();
  const dealLostReason = String(body['deal_lost_reason'] ?? '').trim();
  const closeDate      = String(body['close_date']      ?? '').trim();

  // ── Validate ──────────────────────────────────────────────────────────────
  if (!firstName || !lastName || !email || !phone || !companyName) {
    res.status(400).json({ success: false, error: 'All 5 fields are required: first_name, last_name, email, phone, company_name.' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ success: false, error: `"${email}" is not a valid email address.` });
    return;
  }
  if (!Object.keys(AGENT_IDS).includes(rawCallerType)) {
    res.status(400).json({ success: false, error: `caller_type must be "mql" or "closed_lost".` });
    return;
  }
  const callerType = rawCallerType as CallerType;

  logger.info('webrtc:start-call:request', { email, firstName, lastName, companyName });

  try {
    // ── Step 1: Lead lookup by email (primary) or phone (secondary) ───────────
    let lead: Lead | null = null;

    const { data: byEmail } = await supabase
      .from('leads')
      .select('*')
      .eq('email', email)
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (byEmail) {
      lead = byEmail as Lead;
      logger.info('webrtc:start-call:lead-found-by-email', { leadId: lead.id });
    } else {
      // Try phone (strip non-digits for comparison)
      const phoneDigits = phone.replace(/\D/g, '');
      const { data: allByPhone } = await supabase
        .from('leads')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(50);

      if (allByPhone) {
        const match = (allByPhone as Lead[]).find(l =>
          (l.phone ?? '').replace(/\D/g, '') === phoneDigits && phoneDigits.length >= 10,
        );
        if (match) {
          lead = match;
          logger.info('webrtc:start-call:lead-found-by-phone', { leadId: lead.id });
        }
      }
    }

    // ── Step 2: Upsert lead row ───────────────────────────────────────────────
    const fullName = `${firstName} ${lastName}`;

    if (!lead) {
      // INSERT new row - mql_current_step intentionally NULL so scheduler ignores it
      const { data: inserted, error: insertErr } = await supabase
        .from('leads')
        .insert({
          contact_name:          fullName,
          email,
          phone,
          company_name:          companyName,
          outreach_status:       'active',
          lead_campaign_type:      'Outbound Cold Call Campaign',
          mqlLeadNewOrExisting:  'existing',
        })
        .select('*')
        .single();

      if (insertErr || !inserted) {
        logger.error('webrtc:start-call:lead-insert-failed', { error: insertErr?.message });
        res.status(500).json({ success: false, error: 'Failed to create lead record.' });
        return;
      }
      lead = inserted as Lead;
      logger.info('webrtc:start-call:lead-created', { leadId: lead.id });
    } else {
      // Merge missing fields from form - never overwrite existing data
      const patch: Record<string, string> = {};
      if (!lead.contact_name) patch['contact_name'] = fullName;
      if (!lead.phone)         patch['phone']        = phone;
      if (!lead.company_name)  patch['company_name'] = companyName;
      if (!lead.lead_campaign_type) patch['lead_campaign_type'] = 'Outbound Cold Call Campaign';

      if (Object.keys(patch).length > 0) {
        await supabase.from('leads').update(patch).eq('id', lead.id);
        // Apply patch to in-memory object
        lead = { ...lead, ...patch } as Lead;
        logger.info('webrtc:start-call:lead-patched', { leadId: lead.id, fields: Object.keys(patch) });
      }
    }

    // ── Step 2.5: HubSpot find-or-create (best-effort, non-fatal) ────────────
    try {
      let hsContact: HubSpotContact | null = await getContactByEmail(email);

      if (!hsContact) {
        const createRes = await axios.post<HubSpotContact>(
          'https://api.hubapi.com/crm/v3/objects/contacts',
          {
            properties: {
              email,
              firstname:   firstName,
              lastname:    lastName,
              phone,
              company:     companyName,
            },
          },
          {
            headers: {
              Authorization:  `Bearer ${process.env.HUBSPOT_ACCESS_TOKEN ?? ''}`,
              'Content-Type': 'application/json',
            },
            timeout: 10000,
          },
        );
        hsContact = createRes.data;
        logger.info('webrtc:start-call:hubspot-contact-created', { vid: hsContact?.id });
      } else {
        logger.info('webrtc:start-call:hubspot-contact-found', { vid: hsContact.id });
      }

      // Patch lead row with VID if it was missing
      if (hsContact?.id && !lead.hubspot_contact_vid) {
        await supabase.from('leads').update({ hubspot_contact_vid: hsContact.id }).eq('id', lead.id);
        lead = { ...lead, hubspot_contact_vid: hsContact.id };
        logger.info('webrtc:start-call:lead-vid-patched', { leadId: lead.id, vid: hsContact.id });
      }
    } catch (hsErr) {
      logger.warn('webrtc:start-call:hubspot-find-or-create-failed', { error: getErrorMessage(hsErr) });
    }

    // ── Step 3: Gather HubSpot context (best-effort, non-fatal) ───────────────
    let hubspotCtx = {
      first_name:                        firstName,
      last_name:                         lastName,
      full_name:                         fullName,
      email,
      company_name:                      companyName,
      hubspot_contact_summary:           'No CRM data available for this contact.',
      current_date:                      formatDateLocal(),
      todays_day:                        formatDayLocal(),
      rep_associated:                    REP_NAME,
      rep_name:                          REP_NAME,
      latest_traffic_source:             'Direct',
      latest_traffic_source_drill_down_1: 'Direct',
      latest_traffic_source_drill_down_2: 'N/A',
      create_date:                       formatDateLocal(),
      last_activity_date:                formatDateLocal(),
      rep_meeting_date:                  '',
      mql_lead_type:                     'existing',
      lead_type:                         (lead.lead_campaign_type ?? DEFAULT_LEAD_SEGMENT),
      mql_age:                           'existing',
    };

    try {
      const gathered = await gatherLeadContext(lead);
      hubspotCtx = {
        ...gathered,
        lead_type: gathered.lead_type || (lead.lead_campaign_type ?? DEFAULT_LEAD_SEGMENT),
      };
    } catch (ctxErr) {
      logger.warn('webrtc:start-call:hubspot-context-failed', { leadId: lead.id, error: getErrorMessage(ctxErr) });
    }

    // ── Step 4: Build templateContext + metadata ───────────────────────────────
    const todaysDay      = formatDayLocal();
    const timeGreeting   = getTimeGreetingLocal();
    const currentTime    = formatTimeLocal();
    const currentDate    = formatDateLocal();
    const twoWorkingDays = getTwoWorkingDaysLocal();
    const leadType       = (lead.lead_campaign_type ?? DEFAULT_LEAD_SEGMENT);

    // ── Build templateContext per caller type ────────────────────────────────
    const sharedContext = {
      first_name:                         firstName,
      last_name:                          lastName,
      full_name:                          fullName,
      email:                              lead.email ?? email,
      company_name:                       lead.company_name ?? companyName,
      lead_type:                          hubspotCtx.lead_type || leadType,
      industry_segment:  leadType,
      todays_day:                         todaysDay,
      time_greeting:                      timeGreeting,
      current_time:                       currentTime,
      current_date:                       currentDate,
      personal_phone_number:              lead.phone ?? phone,
      website:                            lead.website ?? '',
      rep_name:                           hubspotCtx.rep_name || REP_NAME,
      hubspot_contact_summary:            hubspotCtx.hubspot_contact_summary,
      lead_row_id:                        lead.id,
      voice_used:                         REP_NAME,
    };

    let templateContext: Record<string, string>;

    if (callerType === 'closed_lost') {
      let dealAgeDays = 90;
      if (closeDate) {
        const closeMs = new Date(closeDate).getTime();
        if (!isNaN(closeMs)) {
          dealAgeDays = Math.max(0, Math.floor((Date.now() - closeMs) / (1000 * 60 * 60 * 24)));
        }
      }
      templateContext = {
        // The voice agent prompt must include {{disclosure_rule}}.
        disclosure_rule: AI_DISCLOSURE,
        ...sharedContext,
        two_working_days: twoWorkingDays,
        rep_associated:   REP_NAME,
        rep_meeting_date: '',
        deal_lost_reason: dealLostReason || 'Bad Timing',
        deal_age_days:    String(dealAgeDays),
        close_date:       closeDate || currentDate,
        call_type:        'closed_lost',
      };
    } else {
      templateContext = {
        // The voice agent prompt must include {{disclosure_rule}}.
        disclosure_rule: AI_DISCLOSURE,
        ...sharedContext,
        two_working_days:                   twoWorkingDays,
        rep_associated:                     hubspotCtx.rep_associated || REP_NAME,
        rep_meeting_date:                   hubspotCtx.rep_meeting_date || '',
        latest_traffic_source:              hubspotCtx.latest_traffic_source || 'Direct',
        latest_traffic_source_drill_down_1: hubspotCtx.latest_traffic_source_drill_down_1 || 'Direct',
        latest_traffic_source_drill_down_2: hubspotCtx.latest_traffic_source_drill_down_2 || 'N/A',
        create_date:                        hubspotCtx.create_date || currentDate,
        last_activity_date:                 hubspotCtx.last_activity_date || currentDate,
        call_type:                          'initial',
      };
    }

    // metadata = subset used by tool endpoints for lead lookup (email is critical)
    const metadata = {
      email:                              lead.email ?? email,
      company_name:                       lead.company_name ?? companyName,
      website:                            lead.website ?? '',
      lead_row_id:                        lead.id,
      voice_used:                         REP_NAME,
      industry_segment:  leadType,
      time_greeting:                      timeGreeting,
      current_time:                       currentTime,
      current_date:                       currentDate,
      todays_day:                         todaysDay,
    };

    logger.info('webrtc:start-call:context-built', { leadId: lead.id, leadType, callerType });

    // ── Step 5: Create Ultravox WebRTC call ───────────────────────────────────
    const agentId = AGENT_IDS[callerType];
    const uvResponse = await axios.post(
      `https://api.ultravox.ai/api/agents/${agentId}/calls`,
      {
        voice: ULTRAVOX_VOICE_ID,
        voiceOverrides: {
          elevenLabs: {
            speed:          0.9,
            useSpeakerBoost: true,
            style:          0.2,
            similarityBoost: 0.65,
            stability:      0.55,
          },
        },
        medium:          { webRtc: {} },
        maxDuration:     '600s',
        templateContext,
        metadata,
      },
      {
        headers: {
          'X-API-Key':    ULTRAVOX_API_KEY,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      },
    );

    const joinUrl = (uvResponse.data as { joinUrl?: string }).joinUrl;
    if (!joinUrl) {
      logger.error('webrtc:start-call:no-join-url', { response: uvResponse.data });
      res.status(500).json({ success: false, error: 'Ultravox did not return a joinUrl.' });
      return;
    }

    logger.info('webrtc:start-call:success', { leadId: lead.id, joinUrl: joinUrl.slice(0, 60) + '...' });

    res.json({ success: true, joinUrl, leadId: lead.id });

  } catch (err) {
    logger.error('webrtc:start-call:error', { error: getErrorMessage(err) });
    res.status(500).json({ success: false, error: `Failed to start call: ${getErrorMessage(err)}` });
  }
}
