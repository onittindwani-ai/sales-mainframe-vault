import axios from 'axios';
import type { Lead } from '../db/leads';
import { logger } from '../utils/logger';
import { BUSINESS_TIMEZONE, LEAD_SEGMENT } from './business-config';
import { REP_BOOKING_LINK } from './cal-com';

export interface LeadTemplateContext {
  first_name: string;
  last_name: string;
  full_name: string;
  email: string;
  company_name: string;
  hubspot_contact_summary: string;
  current_date: string;
  todays_day: string;
  rep_associated: string;
  rep_name: string;
  latest_traffic_source: string;
  latest_traffic_source_drill_down_1: string;
  latest_traffic_source_drill_down_2: string;
  create_date: string;
  last_activity_date: string;
  rep_meeting_date: string;
  mql_lead_type: string;
  /** Segment label from LEAD_SEGMENT, injected into both email and SMS prompts */
  lead_type: string;
  /** "new" or "existing" - from leads.mqlLeadNewOrExisting, injected as {{mql_age}} */
  mql_age: string;
  /** Default Cal.com booking link, substituted into {{booking_link}} */
  booking_link: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function formatDateHuman(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: BUSINESS_TIMEZONE,
    });
  } catch {
    return '';
  }
}

function formatDateOrdinal(dateStr: string | null | undefined): string {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '';
    const month = d.toLocaleDateString('en-US', { month: 'long', timeZone: BUSINESS_TIMEZONE });
    const day = d.toLocaleDateString('en-US', { day: 'numeric', timeZone: BUSINESS_TIMEZONE });
    const year = d.toLocaleDateString('en-US', { year: 'numeric', timeZone: BUSINESS_TIMEZONE });
    const dayNum = parseInt(day, 10);
    const suffix =
      dayNum >= 11 && dayNum <= 13
        ? 'th'
        : ['th', 'st', 'nd', 'rd', 'th'][Math.min(dayNum % 10, 4)] ?? 'th';
    return `${month} ${dayNum}${suffix}, ${year}`;
  } catch {
    return '';
  }
}

function getTodayDay(): string {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    timeZone: BUSINESS_TIMEZONE,
  });
}

function getCurrentDate(): string {
  return formatDateOrdinal(new Date().toISOString());
}

const hubspotAxios = axios.create({ timeout: 8000 });

async function fetchHubSpotContact(
  vid: string,
  token: string,
): Promise<Record<string, unknown>> {
  try {
    const res = await hubspotAxios.get(
      `https://api.hubapi.com/crm/v3/objects/contacts/${vid}`,
      {
        params: {
          properties:
            'firstname,lastname,hs_latest_source,hs_latest_source_data_1,hs_latest_source_data_2,createdate,hs_last_sales_activity_date,hubspot_owner_id,lifecyclestage,hs_lead_status,phone,city,state,country,notes_last_contacted,num_notes,jobtitle,company',
        },
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    const data = res.data as Record<string, unknown>;
    return (data['properties'] as Record<string, unknown>) ?? {};
  } catch (err) {
    logger.warn('fetchHubSpotContact failed', { vid, error: getErrorMessage(err) });
    return {};
  }
}

const CONTACT_HISTORY_URL =
  process.env.CONTACT_HISTORY_URL || 'https://history.example.com/api/contact-info';

interface ContactHistoryItem {
  contact_id: string;
  fetched_at: string;
  summary: string;
}

async function fetchContactHistory(vid: string): Promise<string> {
  try {
    const res = await axios.post<ContactHistoryItem[]>(
      CONTACT_HISTORY_URL,
      { id: vid },
      { timeout: 55000 },
    );
    const items = res.data;
    if (Array.isArray(items) && items.length > 0 && items[0]?.summary) {
      logger.info('fetchContactHistory: got summary', { vid, chars: items[0].summary.length });
      return items[0].summary;
    }
    logger.warn('fetchContactHistory: empty or unexpected response', { vid, data: items });
    return '';
  } catch (err) {
    logger.warn('fetchContactHistory failed', { vid, error: getErrorMessage(err) });
    return '';
  }
}

function buildHubspotSummary(
  contactProps: Record<string, unknown>,
  ownerInfo: { rep_associated: string; rep_name: string },
  meetingDate: string,
): string {
  const parts: string[] = [];

  const lifecycle = contactProps['lifecyclestage'] as string | undefined;
  const leadStatus = contactProps['hs_lead_status'] as string | undefined;
  const createDate = formatDateHuman(contactProps['createdate'] as string | undefined);
  const lastActivity = formatDateHuman(contactProps['hs_last_sales_activity_date'] as string | undefined);
  const source = contactProps['hs_latest_source'] as string | undefined;
  const sourceDrill1 = contactProps['hs_latest_source_data_1'] as string | undefined;
  const sourceDrill2 = contactProps['hs_latest_source_data_2'] as string | undefined;
  const city = contactProps['city'] as string | undefined;
  const state = contactProps['state'] as string | undefined;
  const country = contactProps['country'] as string | undefined;
  const notes = contactProps['num_notes'] as string | undefined;
  const lastContacted = formatDateHuman(contactProps['notes_last_contacted'] as string | undefined);
  const jobtitle = contactProps['jobtitle'] as string | undefined;

  if (lifecycle) parts.push(`Lifecycle: ${lifecycle}`);
  if (leadStatus) parts.push(`Lead Status: ${leadStatus}`);
  if (createDate) parts.push(`Created: ${createDate}`);
  if (lastActivity) parts.push(`Last Activity: ${lastActivity}`);
  if (lastContacted) parts.push(`Last Contacted: ${lastContacted}`);
  if (notes) parts.push(`Notes Count: ${notes}`);
  if (ownerInfo.rep_associated) parts.push(`Owner: ${ownerInfo.rep_associated}`);
  if (meetingDate) parts.push(`Last Meeting: ${meetingDate}`);
  if (source) {
    const sourceStr = [source, sourceDrill1, sourceDrill2].filter(Boolean).join(' > ');
    parts.push(`Source: ${sourceStr}`);
  }
  if (jobtitle) parts.push(`Title: ${jobtitle}`);
  const location = [city, state, country].filter(Boolean).join(', ');
  if (location) parts.push(`Location: ${location}`);

  return parts.join(' | ');
}

async function fetchOwnerName(
  ownerId: string,
  token: string,
): Promise<{ rep_associated: string; rep_name: string }> {
  try {
    const res = await hubspotAxios.get(
      `https://api.hubapi.com/crm/v3/owners/${ownerId}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const data = res.data as Record<string, unknown>;
    const firstName = (data['firstName'] as string) ?? '';
    const lastName = (data['lastName'] as string) ?? '';
    return {
      rep_associated: `${firstName} ${lastName}`.trim(),
      rep_name: firstName,
    };
  } catch (err) {
    logger.warn('fetchOwnerName failed', { ownerId, error: getErrorMessage(err) });
    return { rep_associated: '', rep_name: '' };
  }
}

async function fetchMeetingDetails(
  meetingId: string,
  token: string,
): Promise<Record<string, unknown>> {
  try {
    const res = await hubspotAxios.get(
      `https://api.hubapi.com/crm/v3/objects/meetings/${meetingId}`,
      {
        params: { properties: 'hs_meeting_start_time,hs_meeting_location,hubspot_owner_id' },
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    const data = res.data as Record<string, unknown>;
    return (data['properties'] as Record<string, unknown>) ?? {};
  } catch (err) {
    logger.warn('fetchMeetingDetails failed', { meetingId, error: getErrorMessage(err) });
    return {};
  }
}

async function fetchLatestMeetingDate(vid: string, token: string): Promise<string> {
  try {
    const res = await hubspotAxios.post(
      'https://api.hubapi.com/crm/v3/objects/meetings/search',
      {
        filterGroups: [
          {
            filters: [
              { propertyName: 'associations.contact', operator: 'EQ', value: vid },
            ],
          },
        ],
        sorts: [{ propertyName: 'hs_meeting_start_time', direction: 'DESCENDING' }],
        properties: ['hs_meeting_start_time', 'hs_meeting_title'],
        limit: 1,
      },
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const data = res.data as Record<string, unknown>;
    const results = data['results'] as Array<Record<string, unknown>> | undefined;
    if (!results || results.length === 0) return '';
    const props = results[0]?.['properties'] as Record<string, unknown> | undefined;
    return formatDateHuman(props?.['hs_meeting_start_time'] as string | undefined);
  } catch (err) {
    logger.warn('fetchLatestMeetingDate failed', { vid, error: getErrorMessage(err) });
    return '';
  }
}

// ── No-show meeting context ───────────────────────────────────────────────────

export interface NoshowMeetingContext {
  rep_name: string;
  meeting_host_name: string;
  appointment_date: string;
  meeting_location: string;
}

export async function fetchNoshowMeetingContext(
  contactVid: string,
  meetingId: string | null,
  token: string,
): Promise<NoshowMeetingContext> {
  const result: NoshowMeetingContext = {
    rep_name: '',
    meeting_host_name: '',
    appointment_date: '',
    meeting_location: '',
  };

  try {
    const [contactProps, meetingProps] = await Promise.all([
      fetchHubSpotContact(contactVid, token),
      meetingId ? fetchMeetingDetails(meetingId, token) : Promise.resolve(null),
    ]);

    // Extract both owner IDs up front so we can fetch them in parallel
    const contactOwnerId = contactProps['hubspot_owner_id'] as string | undefined;
    const meetingOwnerId = meetingProps
      ? (meetingProps['hubspot_owner_id'] as string | undefined)
      : undefined;

    const [ownerInfo, hostInfo] = await Promise.all([
      contactOwnerId ? fetchOwnerName(contactOwnerId, token) : Promise.resolve({ rep_associated: '', rep_name: '' }),
      meetingOwnerId ? fetchOwnerName(meetingOwnerId, token) : Promise.resolve({ rep_associated: '', rep_name: '' }),
    ]);

    result.rep_name = ownerInfo.rep_name;
    result.meeting_host_name = hostInfo.rep_name;

    if (meetingProps) {
      // Appointment date from meeting start time
      const startTime = meetingProps['hs_meeting_start_time'] as string | undefined;
      if (startTime) result.appointment_date = formatDateHuman(startTime);

      // Location: detect Google Meet URLs
      const location = (meetingProps['hs_meeting_location'] as string | undefined) ?? '';
      result.meeting_location = location.includes('meet.google.com') ? 'Google Meet' : location;
    }
  } catch (err) {
    logger.warn('fetchNoshowMeetingContext failed', { contactVid, meetingId, error: getErrorMessage(err) });
  }

  return result;
}

export async function gatherLeadContext(lead: Lead): Promise<LeadTemplateContext> {
  const nameParts = (lead.contact_name ?? '').trim().split(/\s+/);
  const first_name = nameParts[0] ?? '';
  const last_name = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

  const baseContext: LeadTemplateContext = {
    first_name,
    last_name,
    full_name: lead.contact_name ?? '',
    email: lead.email ?? '',
    company_name: lead.company_name ?? '',
    hubspot_contact_summary: lead.hubspotContactSummary ?? '',
    current_date: getCurrentDate(),
    todays_day: getTodayDay(),
    rep_associated: '',
    rep_name: '',
    latest_traffic_source: '',
    latest_traffic_source_drill_down_1: '',
    latest_traffic_source_drill_down_2: '',
    create_date: '',
    last_activity_date: '',
    rep_meeting_date: '',
    mql_lead_type: lead.mqlLeadNewOrExisting ?? 'new',
    lead_type: LEAD_SEGMENT,
    mql_age: lead.mqlLeadNewOrExisting ?? 'new',
    booking_link: REP_BOOKING_LINK,
  };

  const vid = lead.hubspot_contact_vid;
  const token = process.env.HUBSPOT_ACCESS_TOKEN;

  if (!vid || !token) {
    logger.debug('gatherLeadContext: skipping HubSpot calls', { leadId: lead.id, hasVid: Boolean(vid), hasToken: Boolean(token) });
    return baseContext;
  }

  const [contactProps, meetingDate] = await Promise.all([
    fetchHubSpotContact(vid, token),
    fetchLatestMeetingDate(vid, token),
  ]);

  const ownerId = contactProps['hubspot_owner_id'] as string | undefined;
  const ownerInfo = ownerId
    ? await fetchOwnerName(ownerId, token)
    : { rep_associated: '', rep_name: '' };

  // Use DB-stored summary if populated; otherwise call contact history API; fall back to built summary
  let hubspotSummary = lead.hubspotContactSummary ?? '';
  let summarySource = 'db';
  if (!hubspotSummary) {
    logger.info('gatherLeadContext: hubspotContactSummary null, fetching from contact history API', { leadId: lead.id, vid });
    hubspotSummary = await fetchContactHistory(vid);
    summarySource = 'history_api';
    if (!hubspotSummary) {
      hubspotSummary = buildHubspotSummary(contactProps, ownerInfo, meetingDate);
      summarySource = 'built';
    }
  }

  logger.info('gatherLeadContext: hubspot summary', {
    leadId: lead.id,
    source: summarySource,
    chars: hubspotSummary.length,
    preview: hubspotSummary.slice(0, 200),
  });

  return {
    ...baseContext,
    hubspot_contact_summary: hubspotSummary || baseContext.hubspot_contact_summary,
    rep_associated: ownerInfo.rep_associated,
    rep_name: ownerInfo.rep_name,
    latest_traffic_source: (contactProps['hs_latest_source'] as string) ?? '',
    latest_traffic_source_drill_down_1: (contactProps['hs_latest_source_data_1'] as string) ?? '',
    latest_traffic_source_drill_down_2: (contactProps['hs_latest_source_data_2'] as string) ?? '',
    create_date: formatDateHuman(contactProps['createdate'] as string | undefined),
    last_activity_date: formatDateHuman(contactProps['hs_last_sales_activity_date'] as string | undefined),
    rep_meeting_date: meetingDate,
  };
}
